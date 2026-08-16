import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, beforeEach, test } from 'node:test';
import { Client } from 'pg';
import { ArenaError } from '../src/lib/contracts';
import { materialize } from '../src/lib/arena/engine';
import { seal, unseal } from '../src/lib/arena/seal';
import { executeCommand, loadEpisode, readEvents } from '../src/lib/arena/service';
import {
  cleanupTempStores,
  cmd,
  currentStoreDir,
  eventsOf,
  newEpisode,
  stateOf,
  useTempStore,
} from './helpers';

/**
 * Whole-system sealed-answer leak sweep.
 *
 * DEFECT-002 was a leak through a surface nobody thought of (an idempotency
 * fingerprint). Testing that one field is redacted would not have caught it and
 * will not catch the next one. So this suite plants a unique sentinel and
 * asserts it appears in **no** externally observable representation before
 * reveal — API responses, event streams, on-disk store, database rows, logs,
 * exception text, replay output, idempotency records, and serialized state.
 *
 * The sentinel is unique per run so a stale artifact from an earlier run cannot
 * make the sweep pass or fail spuriously.
 */

const SENTINEL = `ZZSEALED-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).toUpperCase()}-SENTINELZZ`;

beforeEach(() => {
  process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  useTempStore();
});
after(() => {
  delete process.env.BOTCAST_SEAL_KEY;
  cleanupTempStores();
});

/** Every surface a sealed answer could escape through, captured as text. */
interface Surfaces {
  [name: string]: string;
}

async function captureSurfaces(episodeId: string): Promise<Surfaces> {
  const surfaces: Surfaces = {};

  // 1. Authoritative episode state (what GET /api/episodes/:id serialises).
  const state = await stateOf(episodeId);
  surfaces['episode_state'] = JSON.stringify(state);

  // 2. Event stream (what GET /api/episodes/:id/events serialises).
  const { events } = await readEvents(episodeId, 0);
  surfaces['event_stream'] = JSON.stringify(events);

  // 3. Raw persisted log, including any field a read path might strip.
  surfaces['raw_log'] = JSON.stringify(await eventsOf(episodeId));

  // 4. Replay output.
  surfaces['replay'] = JSON.stringify(materialize(await eventsOf(episodeId)));

  // 5. Idempotency records — the DEFECT-002 vector. Command fingerprints live
  //    inside event payloads, so they are covered by raw_log, but assert the
  //    fingerprint fields explicitly so a regression names itself.
  surfaces['idempotency_records'] = JSON.stringify(
    (await eventsOf(episodeId))
      .map((e) => (e.payload as Record<string, unknown>).__cmd_fingerprint)
      .filter(Boolean),
  );

  // 6. On-disk store contents (the file adapter's "database rows").
  const dir = currentStoreDir();
  surfaces['store_files'] = readdirSync(dir)
    .map((f) => readFileSync(`${dir}/${f}`, 'utf8'))
    .join('\n');

  // 7. Derived sealed-answer records specifically.
  surfaces['sealed_answer_records'] = JSON.stringify(state.sealed_answers);

  return surfaces;
}

function assertAbsent(surfaces: Surfaces, needle: string, when: string): void {
  const leaking = Object.entries(surfaces)
    .filter(([, text]) => text.includes(needle))
    .map(([name]) => name);
  assert.deepEqual(
    leaking,
    [],
    `sentinel leaked ${when} through: ${leaking.join(', ')}`,
  );
}

/** Drive an episode to SEALED_ANSWERS and submit the sentinel. */
async function submitSentinel(): Promise<{ episodeId: string; seatId: string }> {
  const { episodeId, moderatorSeat } = await newEpisode('Leak Sweep');
  await executeCommand(episodeId, cmd('START_EPISODE'));
  await executeCommand(episodeId, cmd('OPEN_ROUND', { topic: 'Sealed round' }));
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // EVIDENCE_RETRIEVAL
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // SEALED_ANSWERS
  await executeCommand(
    episodeId,
    cmd('SUBMIT_SEALED_ANSWER', { seat_id: moderatorSeat, text: SENTINEL }),
  );
  return { episodeId, seatId: moderatorSeat };
}

test('leak sweep: the sentinel appears in no observable surface before reveal', async () => {
  const { episodeId } = await submitSentinel();
  const surfaces = await captureSurfaces(episodeId);

  // Sanity: the sweep is actually looking at populated surfaces.
  assert.ok(surfaces['raw_log'].length > 100, 'raw log captured');
  assert.ok(
    JSON.parse(surfaces['sealed_answer_records']).length === 1,
    'a sealed answer record exists to leak',
  );

  assertAbsent(surfaces, SENTINEL, 'before reveal');
});

test('leak sweep: the sentinel does not leak through captured logs', async () => {
  const captured: string[] = [];
  const original = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    debug: console.debug,
  };
  const capture =
    () =>
    (...args: unknown[]) => {
      captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
  console.log = capture();
  console.error = capture();
  console.warn = capture();
  console.debug = capture();

  try {
    const { episodeId, seatId } = await submitSentinel();
    // Also force a refusal path, which is where careless logging tends to live.
    await executeCommand(
      episodeId,
      cmd('SUBMIT_SEALED_ANSWER', { seat_id: seatId, text: SENTINEL }),
    ).catch(() => undefined);
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
    console.debug = original.debug;
  }

  assert.ok(
    !captured.join('\n').includes(SENTINEL),
    'sentinel must not appear in console output',
  );
});

test('leak sweep: the sentinel does not leak through exception text', async () => {
  process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  const { episodeId, seatId } = await submitSentinel();

  const messages: string[] = [];

  // Wrong phase for a sealed submission.
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
  await executeCommand(
    episodeId,
    cmd('SUBMIT_SEALED_ANSWER', { seat_id: seatId, text: SENTINEL }),
  ).catch((error: unknown) => {
    if (error instanceof ArenaError) {
      messages.push(error.message, JSON.stringify(error.toContract()), String(error.stack));
    }
  });

  // Unknown seat, with the sentinel in the payload.
  await executeCommand(
    episodeId,
    cmd('SUBMIT_SEALED_ANSWER', { seat_id: 'no-such-seat', text: SENTINEL }),
  ).catch((error: unknown) => {
    if (error instanceof ArenaError) {
      messages.push(error.message, JSON.stringify(error.toContract()), String(error.stack));
    }
  });

  // Decryption failure with a wrong key must not echo any material.
  const sealed = seal(SENTINEL);
  process.env.BOTCAST_SEAL_KEY = 'b'.repeat(64);
  try {
    unseal(sealed.envelope, sealed.commitment);
    assert.fail('unseal should have failed with the wrong key');
  } catch (error) {
    messages.push(String((error as Error).message), String((error as Error).stack));
  } finally {
    process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  }

  assert.ok(messages.length >= 3, 'exception paths were actually exercised');
  assert.ok(
    !messages.join('\n').includes(SENTINEL),
    'sentinel must not appear in any error message, contract or stack',
  );

  // Refusals are still recorded, and still leak nothing.
  assertAbsent(await captureSurfaces(episodeId), SENTINEL, 'after refusals');
});

test('leak sweep: after reveal the sentinel appears only in authorized surfaces', async () => {
  const { episodeId } = await submitSentinel();
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // CLAIM_EXTRACTION
  await executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS'));

  const state = await stateOf(episodeId);
  const events = await eventsOf(episodeId);

  // Authorized: the reveal event and the derived record it populates.
  const reveal = events.find((e) => e.type === 'SEALED_ANSWERS_REVEALED');
  assert.ok(JSON.stringify(reveal?.payload).includes(SENTINEL), 'reveal event carries the text');
  const record = state.sealed_answers[0];
  assert.equal(record.revealed, true);
  assert.equal(record.text, SENTINEL);

  // Still absent from the submission event, which is historical truth.
  const submitted = events.find((e) => e.type === 'SEALED_ANSWER_SUBMITTED');
  assert.ok(
    !JSON.stringify(submitted?.payload).includes(SENTINEL),
    'the submission event never contained the plaintext and still does not',
  );

  // Replay after reveal reproduces the text without needing the key.
  delete process.env.BOTCAST_SEAL_KEY;
  try {
    const replayed = materialize(events);
    assert.equal(replayed.sealed_answers[0].text, SENTINEL, 'replay works with no key');
  } finally {
    process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  }
});

test('leak sweep: replay truncated to before the reveal exposes nothing', async () => {
  const { episodeId } = await submitSentinel();
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
  await executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS'));

  const events = await eventsOf(episodeId);
  const revealSeq = events.find((e) => e.type === 'SEALED_ANSWERS_REVEALED')!.sequence;

  // A reviewer replaying history "as of" a point before the reveal must see
  // the episode as it actually was: sealed.
  const before = materialize(events.filter((e) => e.sequence < revealSeq));
  assert.equal(before.sealed_answers[0].revealed, false);
  assert.equal(before.sealed_answers[0].text, null);
  assert.ok(
    !JSON.stringify(before).includes(SENTINEL),
    'point-in-time replay before the reveal must not expose the answer',
  );
});

test('sealing fails closed when no key is configured', async () => {
  const { episodeId, moderatorSeat } = await newEpisode('No Key');
  await executeCommand(episodeId, cmd('START_EPISODE'));
  await executeCommand(episodeId, cmd('OPEN_ROUND', { topic: 'Sealed round' }));
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));

  delete process.env.BOTCAST_SEAL_KEY;
  try {
    await assert.rejects(
      () =>
        executeCommand(
          episodeId,
          cmd('SUBMIT_SEALED_ANSWER', { seat_id: moderatorSeat, text: SENTINEL }),
        ),
      (error: unknown) => error instanceof ArenaError && error.code === 'SEAL_UNAVAILABLE',
    );
  } finally {
    process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  }

  // And nothing was stored.
  assertAbsent(await captureSurfaces(episodeId), SENTINEL, 'after a refused seal');
});

test('a tampered envelope is refused rather than silently returning other text', () => {
  const sealed = seal(SENTINEL);
  const other = seal('a different answer');
  // Swap in another envelope while keeping the original commitment.
  assert.throws(
    () => unseal(other.envelope, sealed.commitment),
    (error: unknown) =>
      error instanceof ArenaError && error.code === 'SEAL_COMMITMENT_MISMATCH',
  );
});

/**
 * Database-row sweep. This is the surface redaction could never cover, and the
 * reason sealing became structural rather than a read-path filter.
 *
 * Skips loudly without TEST_DATABASE_URL — an unrun database sweep is not
 * evidence that the database is clean.
 */
test(
  'leak sweep: the sentinel appears in no Postgres row before reveal',
  { skip: process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL not set' },
  async () => {
    const { PostgresEventStore, setStoreForTesting } = await import('../src/lib/arena/store');
    const store = new PostgresEventStore(process.env.TEST_DATABASE_URL!);
    await store.init();
    setStoreForTesting(store);

    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();

    try {
      const { episodeId } = await submitSentinel();

      // Search every column of every row, not just the payload we expect.
      const all = await client.query(
        `SELECT episode_id, sequence, event_id, type, actor::text AS actor,
                command_id, supersedes, payload::text AS payload
           FROM episode_events WHERE episode_id = $1 ORDER BY sequence`,
        [episodeId],
      );
      assert.ok(all.rows.length > 0, 'rows exist to search');
      const dump = JSON.stringify(all.rows);
      assert.ok(!dump.includes(SENTINEL), 'no Postgres row may contain the sealed plaintext');

      // A direct full-text probe across the whole table, in case a future
      // change writes the answer to a different episode or column.
      const probe = await client.query(
        `SELECT count(*)::int AS hits FROM episode_events
          WHERE payload::text LIKE $1 OR actor::text LIKE $1 OR event_id LIKE $1`,
        [`%${SENTINEL}%`],
      );
      assert.equal(probe.rows[0].hits, 0, 'table-wide probe finds no plaintext');

      // After reveal the plaintext is authorized to exist in exactly one row.
      const engine = (await loadEpisode(episodeId)).engine;
      assert.ok(engine.state().sealed_answers.length === 1);
      await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
      await executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS'));

      const after = await client.query(
        `SELECT type, count(*)::int AS hits FROM episode_events
          WHERE episode_id = $1 AND payload::text LIKE $2 GROUP BY type`,
        [episodeId, `%${SENTINEL}%`],
      );
      assert.deepEqual(
        after.rows,
        [{ type: 'SEALED_ANSWERS_REVEALED', hits: 1 }],
        'after reveal the plaintext exists only in the reveal event',
      );
    } finally {
      await client.end();
      await store.close();
      setStoreForTesting(undefined);
    }
  },
);
