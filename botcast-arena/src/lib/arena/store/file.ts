import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArenaError, type EpisodeEvent, type PendingEvent } from '@/lib/contracts';
import { isDeployedEnvironment, type EpisodeSummary, type EventStore } from './types';

const MODULE_ID = 'M11_PERSISTENCE_AND_PROJECT_MEMORY';

/**
 * LOCAL DEVELOPMENT ADAPTER ONLY — never a production store.
 *
 * This exists so `npm run dev` and the test suite can exercise the real
 * event-sourced code path without provisioning Postgres. It is deliberately
 * hostile to being used anywhere else:
 *
 *   - `productionApproved` is false, and the resolver refuses to select it in a
 *     deployed environment.
 *   - the constructor throws if it is instantiated in a deployed environment
 *     at all, so it cannot be reached by a code path that skips the resolver.
 *
 * The point of the second guard is that a fail-closed architecture stops being
 * fail-closed the moment there is one convenient way around it.
 */
export class FileEventStore implements EventStore {
  readonly kind = 'file' as const;
  readonly durable = true;
  readonly productionApproved = false;

  constructor(private readonly directory: string) {
    if (isDeployedEnvironment()) {
      throw new ArenaError(
        'PERSISTENCE_UNAVAILABLE',
        'FileEventStore is a local development adapter and must never serve a deployed environment; set DATABASE_URL to a Postgres instance',
        MODULE_ID,
      );
    }
    mkdirSync(this.directory, { recursive: true });
  }

  init(): Promise<void> {
    return Promise.resolve();
  }

  private pathFor(episodeId: string): string {
    // Episode ids are generated internally, but never let one escape the dir.
    if (!/^[A-Za-z0-9._-]+$/.test(episodeId)) {
      throw new ArenaError('CONTRACT_VIOLATION', `invalid episode id ${episodeId}`, MODULE_ID);
    }
    return join(this.directory, `${episodeId}.json`);
  }

  private readAll(episodeId: string): EpisodeEvent[] {
    try {
      return JSON.parse(readFileSync(this.pathFor(episodeId), 'utf8')) as EpisodeEvent[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  append(
    episodeId: string,
    expectedHead: number,
    events: PendingEvent[],
  ): Promise<EpisodeEvent[]> {
    if (events.length === 0) return Promise.resolve([]);
    const existing = this.readAll(episodeId);
    if (existing.length !== expectedHead) {
      throw new ArenaError(
        'CONCURRENT_MODIFICATION',
        `another writer advanced episode ${episodeId} past sequence ${expectedHead}`,
        MODULE_ID,
        { episode_id: episodeId, expected_head: expectedHead, actual_head: existing.length },
      );
    }

    const persisted = events.map((pending, index) => {
      const sequence = expectedHead + index + 1;
      return {
        event_id: `${episodeId}:${sequence}`,
        episode_id: episodeId,
        sequence,
        type: pending.type,
        occurred_at: new Date().toISOString(),
        actor: pending.actor,
        command_id: pending.command_id ?? null,
        supersedes: pending.supersedes ?? null,
        payload: pending.payload,
      } satisfies EpisodeEvent;
    });

    // Write-then-rename so a crash mid-write cannot truncate the log.
    const target = this.pathFor(episodeId);
    const temp = `${target}.tmp`;
    writeFileSync(temp, JSON.stringify([...existing, ...persisted], null, 2), 'utf8');
    renameSync(temp, target);
    return Promise.resolve(persisted);
  }

  read(episodeId: string, since = 0): Promise<EpisodeEvent[]> {
    return Promise.resolve(this.readAll(episodeId).filter((e) => e.sequence > since));
  }

  list(): Promise<EpisodeSummary[]> {
    const files = readdirSync(this.directory).filter((f) => f.endsWith('.json'));
    const summaries = files.map((file) => {
      const events = this.readAll(file.replace(/\.json$/, ''));
      const created = events.find((e) => e.type === 'EPISODE_CREATED');
      const shell = (created?.payload ?? {}) as Record<string, unknown>;
      return {
        episode_id: file.replace(/\.json$/, ''),
        title: String(shell.title ?? 'Untitled Episode'),
        series: String(shell.series ?? 'BotCast Arena'),
        head_sequence: events.length,
        created_at: created?.occurred_at ?? new Date(0).toISOString(),
      };
    });
    return Promise.resolve(
      summaries.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    );
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
