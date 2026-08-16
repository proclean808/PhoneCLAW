import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ArenaError } from '../src/lib/contracts';
import { ArenaEngine } from '../src/lib/arena/engine';
import { PostgresEventStore, setStoreForTesting } from '../src/lib/arena/store';
import { createEpisode, executeCommand, loadEpisode } from '../src/lib/arena/service';
import { MOD, cmd } from './helpers';

/**
 * M02 durability gate: "Episode state survives client disconnect/reconnect."
 *
 * Proven against a real PostgreSQL server, not an in-memory emulation. Set
 * TEST_DATABASE_URL to run; the suite skips loudly when it is absent rather
 * than passing vacuously.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe('Postgres event store', { skip: DATABASE_URL ? false : 'TEST_DATABASE_URL not set' }, () => {
  let store: PostgresEventStore;

  before(async () => {
    store = new PostgresEventStore(DATABASE_URL!);
    await store.init();
    setStoreForTesting(store);
  });

  after(async () => {
    setStoreForTesting(undefined);
    await store?.close();
  });

  test('M02: episode state survives losing the writer entirely', async () => {
    const episode = await createEpisode({ title: 'Durability', moderator_id: MOD.actor_id });
    const moderatorSeat = `${episode.episode_id}-moderator`;

    await executeCommand(episode.episode_id, cmd('START_EPISODE'));
    await executeCommand(episode.episode_id, cmd('OPEN_ROUND', { topic: 'Durable topic' }));
    await executeCommand(episode.episode_id, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));

    // Simulate the client and its serving instance going away: drop every
    // in-process handle and rebuild from Postgres alone.
    const reconnected = new PostgresEventStore(DATABASE_URL!);
    try {
      const events = await reconnected.read(episode.episode_id);
      const rebuilt = ArenaEngine.fromEvents(events).state();

      assert.equal(rebuilt.status, 'LIVE');
      assert.equal(rebuilt.rounds.length, 1);
      assert.equal(rebuilt.rounds[0].topic, 'Durable topic');
      assert.equal(rebuilt.floor?.seat_id, moderatorSeat);
      assert.equal(rebuilt.seats.length, episode.seats.length);
    } finally {
      await reconnected.close();
    }
  });

  test('M02: idempotency holds across a reconnect, not just in process memory', async () => {
    const episode = await createEpisode({ title: 'Idempotent', moderator_id: MOD.actor_id });
    await executeCommand(episode.episode_id, cmd('START_EPISODE'));

    const command = cmd('OPEN_ROUND', { topic: 'Only once' });
    await executeCommand(episode.episode_id, command);
    const headAfterFirst = (await store.read(episode.episode_id)).length;

    // A different store instance stands in for a different serverless instance.
    const other = new PostgresEventStore(DATABASE_URL!);
    setStoreForTesting(other);
    try {
      const replay = await executeCommand(episode.episode_id, command);
      assert.equal(replay.replayed, true, 'recognised as a duplicate on another instance');
      assert.equal((await store.read(episode.episode_id)).length, headAfterFirst);
      assert.equal(replay.episode.rounds.length, 1);
    } finally {
      setStoreForTesting(store);
      await other.close();
    }
  });

  test('M02: a lost concurrency race is rejected, never renumbered', async () => {
    const episode = await createEpisode({ title: 'Concurrency', moderator_id: MOD.actor_id });
    const head = (await store.read(episode.episode_id)).length;

    // Two writers both believe they are appending at the same head.
    await store.append(episode.episode_id, head, [
      { type: 'EPISODE_STARTED', actor: MOD, payload: {}, command_id: null, supersedes: null },
    ]);

    await assert.rejects(
      () =>
        store.append(episode.episode_id, head, [
          { type: 'EPISODE_PAUSED', actor: MOD, payload: {}, command_id: null, supersedes: null },
        ]),
      (error: unknown) =>
        error instanceof ArenaError && error.code === 'CONCURRENT_MODIFICATION',
    );

    // The winner's event is intact and the log has no duplicate sequence.
    const events = await store.read(episode.episode_id);
    const sequences = events.map((e) => e.sequence);
    assert.deepEqual(sequences, [...new Set(sequences)], 'sequences are unique');
    assert.equal(events[head].type, 'EPISODE_STARTED');
  });

  test('M02: concurrent commands both resolve without corrupting the log', async () => {
    const episode = await createEpisode({ title: 'Parallel', moderator_id: MOD.actor_id });
    await executeCommand(episode.episode_id, cmd('START_EPISODE'));

    // Fired together; the service retries whichever loses the race.
    const results = await Promise.allSettled([
      executeCommand(episode.episode_id, cmd('JOIN_PARTICIPANT', { participant_id: 'a' })),
      executeCommand(episode.episode_id, cmd('JOIN_PARTICIPANT', { participant_id: 'b' })),
      executeCommand(episode.episode_id, cmd('JOIN_PARTICIPANT', { participant_id: 'c' })),
    ]);
    assert.ok(
      results.every((r) => r.status === 'fulfilled'),
      `all commands resolved: ${JSON.stringify(results.map((r) => r.status))}`,
    );

    const events = await store.read(episode.episode_id);
    const sequences = events.map((e) => e.sequence);
    assert.deepEqual(sequences, [...new Set(sequences)], 'no duplicate sequences');
    assert.deepEqual(
      sequences,
      Array.from({ length: sequences.length }, (_, i) => i + 1),
      'sequences are gapless',
    );

    const state = (await loadEpisode(episode.episode_id)).engine.state();
    assert.deepEqual(
      state.participants.map((p) => p.participant_id).sort(),
      ['a', 'b', 'c'],
    );
  });

  test('M06: the append-only log offers no update or delete path', async () => {
    const episode = await createEpisode({ title: 'AppendOnly', moderator_id: MOD.actor_id });
    const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(store));
    for (const forbidden of ['update', 'delete', 'remove', 'truncate', 'edit']) {
      assert.ok(
        !surface.some((m) => m.toLowerCase().includes(forbidden)),
        `store exposes no ${forbidden} method`,
      );
    }
    // And the events themselves are only ever read back in order.
    const events = await store.read(episode.episode_id);
    assert.deepEqual(
      events.map((e) => e.sequence),
      [...events.map((e) => e.sequence)].sort((a, b) => a - b),
    );
  });
});
