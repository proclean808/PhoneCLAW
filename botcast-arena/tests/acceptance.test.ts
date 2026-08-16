import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArenaError } from '../src/lib/contracts';
import { materialize } from '../src/lib/arena/engine';
import { assertBindingUsable, providerHealth } from '../src/lib/arena/gateway';
import { MOD, buildEngine, nextId, openRoundAtCrossExam } from './helpers';

/**
 * Acceptance evidence for the gates the module matrix claims. Each test names
 * the gate it proves, so the matrix stays falsifiable rather than decorative.
 */

test('M02: only the seat holding the floor lease may publish a turn', () => {
  const { engine, seatA, seatB } = buildEngine();
  openRoundAtCrossExam(engine);

  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });

  // The lease holder publishes fine.
  engine.execute({
    command_id: nextId('cmd'),
    type: 'PUBLISH_TURN',
    actor: MOD,
    payload: { seat_id: seatA, text: 'Opening statement.' },
  });

  // The other seat is refused, and told who actually holds the floor.
  assert.throws(
    () =>
      engine.execute({
        command_id: nextId('cmd'),
        type: 'PUBLISH_TURN',
        actor: MOD,
        payload: { seat_id: seatB, text: 'Interrupting.' },
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'FLOOR_NOT_HELD',
  );
});

test('M02: a second grant while the floor is held is refused', () => {
  const { engine, seatA, seatB } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });
  assert.throws(
    () =>
      engine.execute({
        command_id: nextId('cmd'),
        type: 'GRANT_FLOOR',
        actor: MOD,
        payload: { seat_id: seatB },
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'FLOOR_ALREADY_HELD',
  );
});

test('M02: human barge-in revokes the lease and frees the floor', () => {
  const { engine, seatA, seatB } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'REVOKE_FLOOR',
    actor: MOD,
    payload: { reason: 'HUMAN_BARGE_IN' },
  });

  assert.equal(engine.state().floor, null);
  const revoked = engine.ledger.all().find((e) => e.type === 'FLOOR_REVOKED');
  assert.equal(revoked?.payload.reason, 'HUMAN_BARGE_IN');

  // The floor is immediately grantable to another seat after barge-in.
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatB },
  });
  assert.equal(engine.state().floor?.seat_id, seatB);
});

test('M02: a duplicate command_id produces no second state transition', () => {
  const { engine, seatA } = buildEngine();
  openRoundAtCrossExam(engine);

  const commandId = nextId('cmd');
  const command = {
    command_id: commandId,
    type: 'GRANT_FLOOR' as const,
    actor: MOD,
    payload: { seat_id: seatA },
  };

  const first = engine.execute(command);
  const lengthAfterFirst = engine.ledger.length;
  const second = engine.execute(command);

  assert.equal(engine.ledger.length, lengthAfterFirst, 'ledger must not grow on replay');
  assert.deepEqual(second, first, 'replay returns the original events');
});

test('M02: reusing a command_id with a different payload is a conflict', () => {
  const { engine, seatA, seatB } = buildEngine();
  openRoundAtCrossExam(engine);
  const commandId = nextId('cmd');
  engine.execute({
    command_id: commandId,
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });
  assert.throws(
    () =>
      engine.execute({
        command_id: commandId,
        type: 'GRANT_FLOOR',
        actor: MOD,
        payload: { seat_id: seatB },
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'IDEMPOTENCY_CONFLICT',
  );
});

test('M07: initial answers stay sealed until the protocol permits reveal', () => {
  const { engine, seatA } = buildEngine();
  engine.execute({ command_id: nextId('cmd'), type: 'START_EPISODE', actor: MOD, payload: {} });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'OPEN_ROUND',
    actor: MOD,
    payload: { topic: 'Sealed round' },
  });
  // INTAKE -> EVIDENCE_RETRIEVAL -> SEALED_ANSWERS
  engine.execute({ command_id: nextId('cmd'), type: 'ADVANCE_PHASE', actor: MOD, payload: {} });
  engine.execute({ command_id: nextId('cmd'), type: 'ADVANCE_PHASE', actor: MOD, payload: {} });

  engine.execute({
    command_id: nextId('cmd'),
    type: 'SUBMIT_SEALED_ANSWER',
    actor: MOD,
    payload: { seat_id: seatA, text: 'My sealed position.' },
  });

  // The submission event must not leak the answer text.
  const submitted = engine.ledger.all().find((e) => e.type === 'SEALED_ANSWER_SUBMITTED');
  assert.equal(submitted?.payload.sealed, true);
  assert.ok(
    !JSON.stringify(submitted?.payload).includes('My sealed position'),
    'sealed answer text must not appear in the readable stream before reveal',
  );

  // Revealing during the sealed phase is refused.
  assert.throws(
    () =>
      engine.execute({
        command_id: nextId('cmd'),
        type: 'REVEAL_SEALED_ANSWERS',
        actor: MOD,
        payload: {},
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'SEALED_ROUND_VIOLATION',
  );

  // After advancing to CLAIM_EXTRACTION the reveal is permitted.
  engine.execute({ command_id: nextId('cmd'), type: 'ADVANCE_PHASE', actor: MOD, payload: {} });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'REVEAL_SEALED_ANSWERS',
    actor: MOD,
    payload: {},
  });
  const revealed = engine.ledger.all().find((e) => e.type === 'SEALED_ANSWERS_REVEALED');
  assert.ok(JSON.stringify(revealed?.payload).includes('My sealed position'));
});

test('M07: a minority report survives after final answers', () => {
  const { engine, seatB } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'RECORD_MINORITY_REPORT',
    actor: MOD,
    payload: { seat_id: seatB, position: 'I dissent from the synthesis.' },
  });
  const reports = engine.minorityReportRecords();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].position, 'I dissent from the synthesis.');
});

test('M06: corrections supersede rather than delete history', () => {
  const { engine, seatA } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });
  const turn = engine.execute({
    command_id: nextId('cmd'),
    type: 'PUBLISH_TURN',
    actor: MOD,
    payload: { seat_id: seatA, text: 'The figure is 41 percent.' },
  })[0];

  const lengthBefore = engine.ledger.length;
  engine.execute({
    command_id: nextId('cmd'),
    type: 'ISSUE_CORRECTION',
    actor: MOD,
    payload: { supersedes: turn.sequence, note: 'The figure is 14 percent.' },
  });

  assert.equal(engine.ledger.length, lengthBefore + 1, 'correction appends');
  const original = engine.ledger.all()[turn.sequence - 1];
  assert.equal(original.payload.text, 'The figure is 41 percent.', 'original is untouched');

  const timeline = engine.replay();
  assert.equal(timeline[turn.sequence - 1].superseded, true);
});

test('M01: replay from the event log recreates derived episode state', () => {
  const { engine, seatA, seatB } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'JOIN_PARTICIPANT',
    actor: MOD,
    payload: { participant_id: 'human-1' },
  });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatA },
  });
  engine.execute({ command_id: nextId('cmd'), type: 'YIELD_FLOOR', actor: MOD, payload: {} });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: seatB },
  });

  const live = engine.state();
  const rebuilt = materialize(live, engine.ledger.all());

  assert.equal(rebuilt.status, live.status);
  assert.equal(rebuilt.current_round_id, live.current_round_id);
  assert.equal(rebuilt.floor?.seat_id, live.floor?.seat_id);
  assert.deepEqual(
    rebuilt.seats.map((s) => [s.seat_id, s.status]),
    live.seats.map((s) => [s.seat_id, s.status]),
  );
  assert.deepEqual(
    rebuilt.rounds.map((r) => [r.round_id, r.phase]),
    live.rounds.map((r) => [r.round_id, r.phase]),
  );
  assert.deepEqual(
    rebuilt.participants.map((p) => p.participant_id),
    live.participants.map((p) => p.participant_id),
  );
});

test('M04: an unconfigured provider fails closed instead of substituting', () => {
  // The test environment carries no provider credentials, which is the same
  // posture as the default deployment.
  const health = providerHealth();
  const configured = health.filter((p) => p.configured);
  assert.equal(configured.length, 0, 'this test asserts the unconfigured posture');

  assert.throws(
    () =>
      assertBindingUsable({
        provider: 'anthropic',
        model_id: 'some-pinned-model',
        byok: false,
        fallback_policy: 'FAIL_CLOSED',
        explicit_alternates: [],
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'PROVIDER_UNCONFIGURED',
  );
});

test('M02: a refused command surfaces a failure event rather than passing silently', () => {
  const { engine, seatA } = buildEngine();
  // Episode is still DRAFT, so granting the floor is illegal.
  assert.throws(() =>
    engine.execute({
      command_id: nextId('cmd'),
      type: 'GRANT_FLOOR',
      actor: MOD,
      payload: { seat_id: seatA },
    }),
  );
  const failure = engine.ledger.all().find((e) => e.type === 'FAILURE_SURFACED');
  assert.ok(failure, 'the refusal is recorded in the ledger');
  assert.equal((failure.payload.error as { fail_closed: boolean }).fail_closed, true);
});

test('M02: the episode kill switch blocks further live commands', () => {
  const { engine, seatA } = buildEngine();
  openRoundAtCrossExam(engine);
  engine.execute({
    command_id: nextId('cmd'),
    type: 'ENGAGE_KILL_SWITCH',
    actor: MOD,
    payload: { scope: 'episode' },
  });
  assert.throws(
    () =>
      engine.execute({
        command_id: nextId('cmd'),
        type: 'GRANT_FLOOR',
        actor: MOD,
        payload: { seat_id: seatA },
      }),
    (error: unknown) => error instanceof ArenaError && error.code === 'KILL_SWITCH_ENGAGED',
  );
});
