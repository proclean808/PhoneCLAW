import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { materialize } from '../src/lib/arena/engine';
import { executeCommand } from '../src/lib/arena/service';
import { PERSONA_ROSTER } from '../src/lib/arena/personas';
import { PROVIDER_REGISTRY } from '../src/lib/arena/gateway';
import {
  cleanupTempStores,
  cmd,
  eventsOf,
  newEpisode,
  openRoundAtCrossExam,
  pinAndReady,
  stateOf,
  useTempStore,
} from './helpers';

/**
 * DEFECT-001 regression suite (build contract v1.0.1).
 *
 * The contract's own regression test:
 *
 *   "Replay an Episode from empty state with seed roster and current registry
 *    unavailable; the reconstructed Seat roster must match the original
 *    historical state."
 *
 * `materialize()` takes only an ordered event array — it has no seed parameter
 * at all — so the structural half of this is enforced by the type signature.
 * These tests prove the behavioural half.
 */

beforeEach(() => useTempStore());
after(() => cleanupTempStores());

/** The v1.0.1 required_payload.seat keys, verbatim from the contract. */
const REQUIRED_SEAT_KEYS = [
  'seat_id',
  'episode_id',
  'persona_id',
  'persona_version',
  'participant_id',
  'provider_id',
  'model_id',
  'model_version',
  'provider_account_ref',
  'memory_scope',
  'tool_scope',
  'channel_presence',
  'voice_profile_ref',
  'visual_identity_ref',
  'capabilities',
  'policy_version',
  'created_at',
];

/**
 * Run a function with the persona roster and provider registry emptied.
 *
 * This is the "registry unavailable" condition. Both are module-level arrays,
 * so emptying them in place is genuinely visible to any code that consults
 * them — if replay touched either, these tests would fail.
 */
function withRegistriesUnavailable<T>(run: () => T): T {
  const personas = PERSONA_ROSTER.splice(0, PERSONA_ROSTER.length);
  const providers = PROVIDER_REGISTRY.splice(0, PROVIDER_REGISTRY.length);
  try {
    assert.equal(PERSONA_ROSTER.length, 0, 'persona registry is empty during replay');
    assert.equal(PROVIDER_REGISTRY.length, 0, 'provider registry is empty during replay');
    return run();
  } finally {
    PERSONA_ROSTER.push(...personas);
    PROVIDER_REGISTRY.push(...providers);
  }
}

/** Exercise a broad slice of the event surface so replay has real work to do. */
async function buildRichEpisode(): Promise<string> {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode('Replay Episode');
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);

  await executeCommand(episodeId, cmd('JOIN_PARTICIPANT', { participant_id: 'human-1' }));
  await executeCommand(episodeId, cmd('JOIN_PARTICIPANT', { participant_id: 'human-2' }));
  await executeCommand(episodeId, cmd('LEAVE_PARTICIPANT', { participant_id: 'human-2' }));

  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: modelSeats[1],
      memory_scope: { policy: 'SERIES_SCOPED', namespaces: ['season-1'] },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('REBIND_SEAT', {
      seat_id: modelSeats[1],
      provider_id: 'openai',
      model_id: 'gpt-replay-pinned',
      model_version: '2026-02-02',
      capabilities: {
        streaming: true,
        tools: false,
        vision: false,
        audio: false,
        context_tokens: 64000,
      },
      reason: 'replay coverage',
    }),
  );
  await executeCommand(
    episodeId,
    cmd('DEACTIVATE_SEAT', { seat_id: modelSeats[2], reason: 'withdrew' }),
  );

  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'The figure is 41 percent.' }),
  );
  await executeCommand(episodeId, cmd('YIELD_FLOOR'));

  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'replay-corr-1',
      target_sequence: turn.events[0].sequence,
      note: 'Transposed digits.',
      replacement_text: 'The figure is 14 percent.',
    }),
  );
  await executeCommand(
    episodeId,
    cmd('APPROVE_CORRECTION', { correction_id: 'replay-corr-1' }),
  );

  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: modelSeats[0] }));
  await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', {
      seat_id: modelSeats[0],
      text: 'A second turn.',
      telemetry: {
        provider_id: 'anthropic',
        model_id: 'claude-test-pinned',
        model_version: null,
        provider_request_id: 'msg_replay',
        latency_ms: 123,
        input_tokens: 10,
        output_tokens: 20,
        cost_usd: null,
        attempts: 1,
      },
    }),
  );

  return episodeId;
}

test('M01/M06: replay from the ordered log alone recreates identical derived state', async () => {
  const episodeId = await buildRichEpisode();
  const live = await stateOf(episodeId);
  const events = await eventsOf(episodeId);

  const replayed = withRegistriesUnavailable(() => materialize(events));

  // Compare everything except the lazily-expiring floor, which is time-derived.
  const { floor: liveFloor, ...liveRest } = live;
  const { floor: replayedFloor, ...replayedRest } = replayed;
  assert.deepEqual(replayedRest, liveRest, 'derived state matches field-for-field');
  assert.equal(replayedFloor?.seat_id ?? null, liveFloor?.seat_id ?? null);
});

test('DEFECT-001: the seat roster rebuilds with seed roster and registries unavailable', async () => {
  const episodeId = await buildRichEpisode();
  const live = await stateOf(episodeId);
  const events = await eventsOf(episodeId);

  const replayed = withRegistriesUnavailable(() => materialize(events));

  assert.equal(replayed.seats.length, live.seats.length);
  assert.deepEqual(
    replayed.seats.map((s) => s.snapshot),
    live.seats.map((s) => s.snapshot),
    'immutable snapshots match exactly',
  );
  assert.deepEqual(
    replayed.seats.map((s) => [s.snapshot.seat_id, s.status, s.provider_id, s.model_id, s.active]),
    live.seats.map((s) => [s.snapshot.seat_id, s.status, s.provider_id, s.model_id, s.active]),
    'derived seat state matches, including post-rebind bindings',
  );
  // Display identity survives without the persona registry.
  assert.ok(replayed.seats.every((s) => s.snapshot.display_name.length > 0));
});

test('v1.0.1: every SEAT_ASSIGNED carries the complete required payload', async () => {
  const episodeId = await buildRichEpisode();
  const events = await eventsOf(episodeId);
  const assigned = events.filter((e) => e.type === 'SEAT_ASSIGNED');
  assert.ok(assigned.length >= 4, 'roster was seated via events');

  for (const event of assigned) {
    const seat = (event.payload as { seat?: Record<string, unknown> }).seat;
    assert.ok(seat, `${event.event_id} embeds a seat snapshot`);
    for (const key of REQUIRED_SEAT_KEYS) {
      assert.ok(key in seat, `${event.event_id} seat is missing required key ${key}`);
    }
    // Capabilities are snapshotted so replay needs no provider registry.
    assert.equal(typeof (seat.capabilities as Record<string, unknown>).streaming, 'boolean');
  }
});

test('v1.0.1: mutating the current registries does not alter replay results', async () => {
  const episodeId = await buildRichEpisode();
  const events = await eventsOf(episodeId);

  const baseline = materialize(events);

  // Corrupt the current registry: rename every persona and drop every provider.
  const originalNames = PERSONA_ROSTER.map((p) => p.display_name);
  PERSONA_ROSTER.forEach((p) => {
    p.display_name = 'MUTATED';
  });
  const providers = PROVIDER_REGISTRY.splice(0, PROVIDER_REGISTRY.length);
  try {
    const afterMutation = materialize(events);
    assert.deepEqual(afterMutation, baseline, 'replay is immune to registry drift');
    assert.ok(
      !JSON.stringify(afterMutation).includes('MUTATED'),
      'no current-registry value leaked into replayed history',
    );
  } finally {
    PERSONA_ROSTER.forEach((p, i) => {
      p.display_name = originalNames[i];
    });
    PROVIDER_REGISTRY.push(...providers);
  }
});

test('M06: replay reproduces the correction and approval lineage, not just the outcome', async () => {
  const episodeId = await buildRichEpisode();
  const events = await eventsOf(episodeId);
  const replayed = withRegistriesUnavailable(() => materialize(events));

  assert.equal(replayed.corrections.length, 1);
  const correction = replayed.corrections[0];
  assert.equal(correction.correction_id, 'replay-corr-1');
  assert.equal(correction.status, 'APPROVED');
  // Both ends of the authority chain survive replay.
  assert.ok(correction.proposed_sequence > 0, 'proposal position preserved');
  assert.ok(
    correction.decided_sequence && correction.decided_sequence > correction.proposed_sequence,
    'approval came after the proposal',
  );
  assert.equal(correction.decided_by?.actor_id, 'moderator-1');
  assert.equal(correction.replacement_text, 'The figure is 14 percent.');

  // The original turn is preserved verbatim and merely marked superseded.
  const target = replayed.turns.find((t) => t.sequence === correction.target_sequence);
  assert.equal(target?.text, 'The figure is 41 percent.');
  assert.equal(target?.superseded, true);
});

test('M06: turn telemetry survives replay exactly as recorded', async () => {
  const episodeId = await buildRichEpisode();
  const replayed = materialize(await eventsOf(episodeId));
  const generated = replayed.turns.find((t) => t.provider_request_id === 'msg_replay');
  assert.ok(generated);
  assert.equal(generated.provider_id, 'anthropic');
  assert.equal(generated.latency_ms, 123);
  assert.equal(generated.input_tokens, 10);
  assert.equal(generated.output_tokens, 20);
  assert.equal(generated.cost_usd, null, 'unmeasured cost stays null through replay');

  // The human moderator turn carries no invented telemetry.
  const human = replayed.turns.find((t) => t.text.startsWith('The figure is 41'));
  assert.equal(human?.provider_id, null);
  assert.equal(human?.latency_ms, null);
});

test('M06: replay is deterministic across repeated runs', async () => {
  const episodeId = await buildRichEpisode();
  const events = await eventsOf(episodeId);
  const a = materialize(events);
  const b = materialize(events);
  assert.deepEqual(a, b);
});

test('M01: an event stream without EPISODE_CREATED is refused, not guessed', async () => {
  const episodeId = await buildRichEpisode();
  const events = await eventsOf(episodeId);
  assert.throws(
    () => materialize(events.filter((e) => e.type !== 'EPISODE_CREATED')),
    /does not begin with EPISODE_CREATED/,
  );
});
