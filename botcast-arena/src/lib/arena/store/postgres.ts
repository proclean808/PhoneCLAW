import { Pool } from 'pg';
import { ArenaError, type EpisodeEvent, type PendingEvent } from '@/lib/contracts';
import type { EpisodeSummary, EventStore } from './types';

const MODULE_ID = 'M11_PERSISTENCE_AND_PROJECT_MEMORY';

/** Postgres unique-violation. This is how we detect a lost concurrency race. */
const UNIQUE_VIOLATION = '23505';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS episode_events (
  episode_id   TEXT        NOT NULL,
  sequence     INTEGER     NOT NULL,
  event_id     TEXT        NOT NULL,
  type         TEXT        NOT NULL,
  occurred_at  TIMESTAMPTZ NOT NULL,
  actor        JSONB       NOT NULL,
  command_id   TEXT,
  supersedes   INTEGER,
  payload      JSONB       NOT NULL,
  PRIMARY KEY (episode_id, sequence)
);

CREATE INDEX IF NOT EXISTS episode_events_command_idx
  ON episode_events (episode_id, command_id)
  WHERE command_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS episode_events_created_idx
  ON episode_events (episode_id, sequence);
`;

/**
 * Production source of truth for episode state.
 *
 * The primary key on (episode_id, sequence) is the concurrency control: two
 * writers racing to append sequence N will see one succeed and one get a
 * unique violation, which becomes CONCURRENT_MODIFICATION and a caller retry.
 * No renumbering, no last-write-wins.
 */
export class PostgresEventStore implements EventStore {
  readonly kind = 'postgres' as const;
  readonly durable = true;
  readonly productionApproved = true;

  private pool: Pool;
  private ready: Promise<void> | null = null;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 5,
      // Vercel's managed Postgres and most hosted providers require TLS but
      // present certs the default verifier rejects; opt in explicitly rather
      // than disabling verification globally.
      ssl: /\bsslmode=(require|verify-full|verify-ca)\b/.test(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
    });
  }

  init(): Promise<void> {
    this.ready ??= this.pool.query(SCHEMA).then(() => undefined);
    return this.ready;
  }

  async append(
    episodeId: string,
    expectedHead: number,
    events: PendingEvent[],
  ): Promise<EpisodeEvent[]> {
    if (events.length === 0) return [];
    await this.init();

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const persisted: EpisodeEvent[] = [];

      for (const [index, pending] of events.entries()) {
        const sequence = expectedHead + index + 1;
        const event: EpisodeEvent = {
          event_id: `${episodeId}:${sequence}`,
          episode_id: episodeId,
          sequence,
          type: pending.type,
          occurred_at: new Date().toISOString(),
          actor: pending.actor,
          command_id: pending.command_id ?? null,
          supersedes: pending.supersedes ?? null,
          payload: pending.payload,
        };
        await client.query(
          `INSERT INTO episode_events
             (episode_id, sequence, event_id, type, occurred_at, actor, command_id, supersedes, payload)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            event.episode_id,
            event.sequence,
            event.event_id,
            event.type,
            event.occurred_at,
            JSON.stringify(event.actor),
            event.command_id,
            event.supersedes,
            JSON.stringify(event.payload),
          ],
        );
        persisted.push(event);
      }

      await client.query('COMMIT');
      return persisted;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: string }).code === UNIQUE_VIOLATION
      ) {
        throw new ArenaError(
          'CONCURRENT_MODIFICATION',
          `another writer advanced episode ${episodeId} past sequence ${expectedHead}`,
          MODULE_ID,
          { episode_id: episodeId, expected_head: expectedHead },
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async read(episodeId: string, since = 0): Promise<EpisodeEvent[]> {
    await this.init();
    const result = await this.pool.query(
      `SELECT episode_id, sequence, event_id, type, occurred_at, actor, command_id, supersedes, payload
         FROM episode_events
        WHERE episode_id = $1 AND sequence > $2
        ORDER BY sequence ASC`,
      [episodeId, since],
    );
    return result.rows.map(rowToEvent);
  }

  async list(): Promise<EpisodeSummary[]> {
    await this.init();
    const result = await this.pool.query(
      `SELECT e.episode_id,
              MAX(e.sequence) AS head_sequence,
              MIN(e.occurred_at) AS created_at,
              (ARRAY_AGG(e.payload ORDER BY e.sequence) FILTER (WHERE e.type = 'EPISODE_CREATED'))[1] AS shell
         FROM episode_events e
        GROUP BY e.episode_id
        ORDER BY MIN(e.occurred_at) DESC`,
    );
    return result.rows.map((row) => {
      const shell = (row.shell ?? {}) as Record<string, unknown>;
      return {
        episode_id: String(row.episode_id),
        title: String(shell.title ?? 'Untitled Episode'),
        series: String(shell.series ?? 'BotCast Arena'),
        head_sequence: Number(row.head_sequence ?? 0),
        created_at: new Date(row.created_at).toISOString(),
      };
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function rowToEvent(row: Record<string, unknown>): EpisodeEvent {
  return {
    event_id: String(row.event_id),
    episode_id: String(row.episode_id),
    sequence: Number(row.sequence),
    type: row.type as EpisodeEvent['type'],
    occurred_at: new Date(row.occurred_at as string).toISOString(),
    actor: row.actor as EpisodeEvent['actor'],
    command_id: row.command_id === null ? null : String(row.command_id),
    supersedes: row.supersedes === null ? null : Number(row.supersedes),
    payload: (row.payload ?? {}) as Record<string, unknown>,
  };
}
