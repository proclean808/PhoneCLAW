import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ArenaError } from '../src/lib/contracts';
import { executeCommand } from '../src/lib/arena/service';
import { assertBindingUsable, generateTurn, providerHealth } from '../src/lib/arena/gateway';
import { PERSONA_ROSTER } from '../src/lib/arena/personas';
import {
  MOD,
  OUTSIDER,
  cleanupTempStores,
  cmd,
  eventsOf,
  newEpisode,
  nextId,
  openRoundAtCrossExam,
  pinAndReady,
  seatSnapshotOf,
  stateOf,
  useTempStore,
} from './helpers';

/**
 * Acceptance evidence. Each test names the gate it proves so the status matrix
 * stays falsifiable — a PASS in the matrix must point at a test here.
 */

beforeEach(() => useTempStore());
after(() => cleanupTempStores());

async function expectRefusal(
  run: () => Promise<unknown>,
  code: string,
): Promise<ArenaError> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof ArenaError, `expected ArenaError, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  throw new Error(`expected refusal ${code}, but the command succeeded`);
}

// ---------------------------------------------------------------- M02 floor

test('M02: only the seat holding the floor lease may publish a turn', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);

  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'Opening statement.' }),
  );

  const error = await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('PUBLISH_TURN', { seat_id: modelSeats[0], text: 'Interrupting.' }),
      ),
    'FLOOR_NOT_HELD',
  );
  assert.equal((error.details as { holder: string }).holder, moderatorSeat);
});

test('M02: a second grant while the floor is held is refused', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  await expectRefusal(
    () => executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: modelSeats[0] })),
    'FLOOR_ALREADY_HELD',
  );
});

test('M02: human barge-in revokes the lease and frees the floor', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);

  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: modelSeats[0] }));
  await executeCommand(episodeId, cmd('REVOKE_FLOOR', { reason: 'HUMAN_BARGE_IN' }));

  assert.equal((await stateOf(episodeId)).floor, null);
  const revoked = (await eventsOf(episodeId)).find((e) => e.type === 'FLOOR_REVOKED');
  assert.equal((revoked?.payload as { reason: string }).reason, 'HUMAN_BARGE_IN');

  // Immediately grantable to another seat after barge-in.
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  assert.equal((await stateOf(episodeId)).floor?.seat_id, moderatorSeat);
});

test('M02: a duplicate command_id produces no second state transition', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);

  const command = cmd('GRANT_FLOOR', { seat_id: moderatorSeat });
  const first = await executeCommand(episodeId, command);
  const headAfterFirst = (await eventsOf(episodeId)).length;

  const second = await executeCommand(episodeId, command);

  assert.equal(second.replayed, true);
  assert.equal((await eventsOf(episodeId)).length, headAfterFirst, 'ledger must not grow');
  assert.deepEqual(
    second.events.map((e) => e.sequence),
    first.events.map((e) => e.sequence),
  );
});

test('M02: reusing a command_id with a different payload is a conflict', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);

  const commandId = nextId();
  await executeCommand(episodeId, {
    command_id: commandId,
    type: 'GRANT_FLOOR',
    actor: MOD,
    payload: { seat_id: moderatorSeat },
  });
  await expectRefusal(
    () =>
      executeCommand(episodeId, {
        command_id: commandId,
        type: 'GRANT_FLOOR',
        actor: MOD,
        payload: { seat_id: modelSeats[0] },
      }),
    'IDEMPOTENCY_CONFLICT',
  );
});

test('M02: two models and one human coexist as seats in one authoritative episode', async () => {
  const { episodeId, modelSeats, moderatorSeat } = await newEpisode();
  const state = await stateOf(episodeId);
  assert.ok(modelSeats.length >= 3, 'at least three model seats');
  assert.ok(state.seats.some((s) => s.snapshot.seat_id === moderatorSeat));
  assert.equal(
    state.seats.filter((s) => s.snapshot.participant_kind === 'HUMAN').length,
    1,
  );
});

test('M02: every material command is traceable to actor, event and resulting state', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  const command = cmd('GRANT_FLOOR', { seat_id: moderatorSeat });
  const outcome = await executeCommand(episodeId, command);

  const granted = outcome.events.find((e) => e.type === 'FLOOR_GRANTED');
  assert.ok(granted);
  assert.equal(granted.command_id, command.command_id);
  assert.equal(granted.actor.actor_id, MOD.actor_id);
  assert.equal(outcome.episode.floor?.seat_id, moderatorSeat);
});

test('M02: a refused command surfaces a failure event rather than passing silently', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  // Episode is still DRAFT, so granting the floor is illegal.
  await expectRefusal(
    () => executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat })),
    'ILLEGAL_STATE_TRANSITION',
  );

  const failure = (await eventsOf(episodeId)).find((e) => e.type === 'FAILURE_SURFACED');
  assert.ok(failure, 'the refusal is recorded in the ledger');
  assert.equal((failure.payload.error as { fail_closed: boolean }).fail_closed, true);
});

test('M02: a refused command applies no partial state transition', async () => {
  const { episodeId, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  const before = await stateOf(episodeId);

  // modelSeats[0] is BLOCKED (model UNPINNED), so the grant must be refused.
  await expectRefusal(
    () => executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: modelSeats[0] })),
    'SEAT_NOT_SEATED',
  );

  const after = await stateOf(episodeId);
  assert.equal(after.floor, null);
  assert.equal(after.rounds.length, before.rounds.length);
  const events = await eventsOf(episodeId);
  assert.equal(
    events.filter((e) => e.type === 'FLOOR_GRANTED').length,
    0,
    'no FLOOR_GRANTED was written',
  );
});

test('M02/M12: a seat kill switch blocks one seat without stopping the episode', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);

  await executeCommand(
    episodeId,
    cmd('ENGAGE_KILL_SWITCH', { scope: 'seat', target: modelSeats[0] }),
  );
  await expectRefusal(
    () => executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: modelSeats[0] })),
    'KILL_SWITCH_ENGAGED',
  );

  // The episode itself is unaffected.
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  assert.equal((await stateOf(episodeId)).status, 'LIVE');
});

test('M02: the episode kill switch blocks further live commands', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('ENGAGE_KILL_SWITCH', { scope: 'episode' }));
  await expectRefusal(
    () => executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat })),
    'KILL_SWITCH_ENGAGED',
  );
});

// ------------------------------------------------------- M07 sealed answers

test('M07: sealed answers stay sealed until the protocol permits reveal', async () => {
  process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  const { episodeId, moderatorSeat } = await newEpisode();
  await executeCommand(episodeId, cmd('START_EPISODE'));
  await executeCommand(episodeId, cmd('OPEN_ROUND', { topic: 'Sealed round' }));
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // EVIDENCE_RETRIEVAL
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // SEALED_ANSWERS

  await executeCommand(
    episodeId,
    cmd('SUBMIT_SEALED_ANSWER', { seat_id: moderatorSeat, text: 'My sealed position.' }),
  );

  await expectRefusal(
    () => executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS')),
    'SEALED_ROUND_VIOLATION',
  );

  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // CLAIM_EXTRACTION
  await executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS'));

  const revealed = (await eventsOf(episodeId)).find(
    (e) => e.type === 'SEALED_ANSWERS_REVEALED',
  );
  assert.ok(revealed);
  delete process.env.BOTCAST_SEAL_KEY;
});

test('M07: the ledger never contains sealed plaintext before reveal', async () => {
  process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  try {
    const { episodeId, moderatorSeat } = await newEpisode();
    await executeCommand(episodeId, cmd('START_EPISODE'));
    await executeCommand(episodeId, cmd('OPEN_ROUND', { topic: 'Sealed round' }));
    await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
    await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
    await executeCommand(
      episodeId,
      cmd('SUBMIT_SEALED_ANSWER', { seat_id: moderatorSeat, text: 'TOPSECRETANSWER' }),
    );

    const beforeReveal = await eventsOf(episodeId);
    assert.ok(
      !JSON.stringify(beforeReveal).includes('TOPSECRETANSWER'),
      'plaintext is never written to the ledger',
    );
    const submitted = beforeReveal.find((e) => e.type === 'SEALED_ANSWER_SUBMITTED');
    assert.ok((submitted?.payload as { commitment?: string }).commitment);
    assert.ok((submitted?.payload as { envelope?: unknown }).envelope);

    await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
    await executeCommand(episodeId, cmd('REVEAL_SEALED_ANSWERS'));
    const afterReveal = await eventsOf(episodeId);
    assert.ok(JSON.stringify(afterReveal).includes('TOPSECRETANSWER'));
  } finally {
    delete process.env.BOTCAST_SEAL_KEY;
  }
});

test('M07: a minority report survives after final answers', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(
    episodeId,
    cmd('RECORD_MINORITY_REPORT', {
      seat_id: moderatorSeat,
      position: 'I dissent from the synthesis.',
    }),
  );
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // JUDGING
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // AUDIENCE_INTERVENTION
  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // FINAL_ANSWERS

  const reports = (await eventsOf(episodeId)).filter(
    (e) => e.type === 'MINORITY_REPORT_RECORDED',
  );
  assert.equal(reports.length, 1);
  assert.equal(
    (reports[0].payload as { position: string }).position,
    'I dissent from the synthesis.',
  );
});

// ------------------------------------------------- M06 correction authority

test('M06: a proposed correction changes no derived authoritative state', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'The figure is 41 percent.' }),
  );
  const targetSeq = turn.events[0].sequence;

  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'corr-1',
      target_sequence: targetSeq,
      note: 'Transposed digits.',
      replacement_text: 'The figure is 14 percent.',
    }),
  );

  const state = await stateOf(episodeId);
  assert.equal(state.corrections[0].status, 'PROPOSED');
  assert.equal(
    state.turns.find((t) => t.sequence === targetSeq)?.superseded,
    false,
    'a proposal must not supersede anything',
  );
});

test('M06: an unauthorized actor cannot approve a correction', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'Original claim.' }),
  );

  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'corr-2',
      target_sequence: turn.events[0].sequence,
      note: 'Please fix.',
    }),
  );

  const error = await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('APPROVE_CORRECTION', { correction_id: 'corr-2' }, OUTSIDER),
      ),
    'NOT_AUTHORIZED',
  );
  assert.ok(error.message.includes(OUTSIDER.actor_id));

  const state = await stateOf(episodeId);
  assert.equal(state.corrections[0].status, 'PROPOSED', 'still pending after refusal');
});

test('M06: an approved correction supersedes without mutating history', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'The figure is 41 percent.' }),
  );
  const targetSeq = turn.events[0].sequence;
  const originalBefore = JSON.stringify(
    (await eventsOf(episodeId)).find((e) => e.sequence === targetSeq),
  );

  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'corr-3',
      target_sequence: targetSeq,
      note: 'Transposed digits.',
      replacement_text: 'The figure is 14 percent.',
    }),
  );
  await executeCommand(episodeId, cmd('APPROVE_CORRECTION', { correction_id: 'corr-3' }));

  const events = await eventsOf(episodeId);
  const originalAfter = JSON.stringify(events.find((e) => e.sequence === targetSeq));
  assert.equal(originalAfter, originalBefore, 'the original event is byte-identical');

  const approval = events.find((e) => e.type === 'CORRECTION_APPROVED');
  assert.equal(approval?.supersedes, targetSeq, 'approval carries the supersedes link');

  const state = await stateOf(episodeId);
  assert.equal(state.corrections[0].status, 'APPROVED');
  assert.equal(state.corrections[0].decided_by?.actor_id, MOD.actor_id);
  assert.equal(state.turns.find((t) => t.sequence === targetSeq)?.superseded, true);
});

test('M06: a rejected correction supersedes nothing and keeps its lineage', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'Contested claim.' }),
  );

  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'corr-4',
      target_sequence: turn.events[0].sequence,
      note: 'I think this is wrong.',
    }),
  );
  await executeCommand(
    episodeId,
    cmd('REJECT_CORRECTION', { correction_id: 'corr-4', reason: 'Source confirms original.' }),
  );

  const state = await stateOf(episodeId);
  assert.equal(state.corrections[0].status, 'REJECTED');
  assert.equal(state.corrections[0].decision_reason, 'Source confirms original.');
  assert.equal(state.turns[0].superseded, false);

  // The whole chain is still in the ledger.
  const types = (await eventsOf(episodeId)).map((e) => e.type);
  assert.ok(types.includes('CORRECTION_PROPOSED'));
  assert.ok(types.includes('CORRECTION_REJECTED'));
});

test('M06: a correction cannot be decided twice', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  const turn = await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'Claim.' }),
  );
  await executeCommand(
    episodeId,
    cmd('PROPOSE_CORRECTION', {
      correction_id: 'corr-5',
      target_sequence: turn.events[0].sequence,
      note: 'fix',
    }),
  );
  await executeCommand(episodeId, cmd('APPROVE_CORRECTION', { correction_id: 'corr-5' }));
  await expectRefusal(
    () => executeCommand(episodeId, cmd('REJECT_CORRECTION', { correction_id: 'corr-5' })),
    'CORRECTION_NOT_PENDING',
  );
});

test('M06: evidence links accept the three defined stances and reject others', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(
    episodeId,
    cmd('RECORD_CLAIM', { seat_id: moderatorSeat, claim_id: 'claim-1', text: 'A claim.' }),
  );
  for (const stance of ['SUPPORTS', 'CONTRADICTS', 'UNRESOLVED']) {
    await executeCommand(
      episodeId,
      cmd('LINK_EVIDENCE', { claim_id: 'claim-1', stance, source_uri: 'https://example.org' }),
    );
  }
  await expectRefusal(
    () => executeCommand(episodeId, cmd('LINK_EVIDENCE', { claim_id: 'claim-1', stance: 'MAYBE' })),
    'CONTRACT_VIOLATION',
  );
});

// ------------------------------------------------- M05 persona / seat rebind

test('M05: a persona rebinds to another provider without changing public identity', async () => {
  const { episodeId, modelSeats } = await newEpisode();
  const seatId = modelSeats[0];

  const before = await stateOf(episodeId);
  const seatBefore = before.seats.find((s) => s.snapshot.seat_id === seatId)!;
  const snapshotBefore = JSON.stringify(seatSnapshotOf(await eventsOf(episodeId), seatId));

  await executeCommand(
    episodeId,
    cmd('REBIND_SEAT', {
      seat_id: seatId,
      provider_id: 'openai',
      model_id: 'gpt-test-pinned',
      model_version: '2026-01-01',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        audio: false,
        context_tokens: 128000,
      },
      reason: 'provider migration',
    }),
  );

  const after = await stateOf(episodeId);
  const seatAfter = after.seats.find((s) => s.snapshot.seat_id === seatId)!;

  // Public identity is unchanged...
  assert.equal(seatAfter.snapshot.persona_id, seatBefore.snapshot.persona_id);
  assert.equal(seatAfter.snapshot.display_name, seatBefore.snapshot.display_name);
  // ...while the effective binding moved.
  assert.equal(seatAfter.provider_id, 'openai');
  assert.equal(seatAfter.model_id, 'gpt-test-pinned');
  assert.equal(seatAfter.binding_history.length, 2);

  // And the original SEAT_ASSIGNED payload was never touched.
  const snapshotAfter = JSON.stringify(seatSnapshotOf(await eventsOf(episodeId), seatId));
  assert.equal(snapshotAfter, snapshotBefore, 'SEAT_ASSIGNED is immutable');
});

test('M05: rebinding without a capabilities snapshot is refused', async () => {
  const { episodeId, modelSeats } = await newEpisode();
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REBIND_SEAT', {
          seat_id: modelSeats[0],
          provider_id: 'openai',
          model_id: 'gpt-test-pinned',
        }),
      ),
    'CONTRACT_VIOLATION',
  );
});

test('M05: seat scope changes are explicit and independently auditable', async () => {
  const { episodeId, modelSeats } = await newEpisode();
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: modelSeats[0],
      tool_scope: { allowed: ['tool.search'], confirm_required: ['tool.search'] },
    }),
  );
  const seat = (await stateOf(episodeId)).seats.find(
    (s) => s.snapshot.seat_id === modelSeats[0],
  )!;
  assert.deepEqual(seat.tool_scope.allowed, ['tool.search']);
  assert.deepEqual(seat.tool_scope.confirm_required, ['tool.search']);
  // The immutable snapshot still records the original scope.
  assert.deepEqual(seat.snapshot.tool_scope.allowed, []);
});

test('M01: no persona in the registry carries a provider or model field', () => {
  for (const persona of PERSONA_ROSTER) {
    const keys = Object.keys(persona);
    assert.ok(!keys.some((k) => /provider|model/i.test(k)), `${persona.persona_id} is clean`);
    assert.ok(!JSON.stringify(persona.identity_refs).match(/anthropic|openai|google|xai/i));
  }
});

// -------------------------------------------------------------- M04 gateway

test('M04: an unconfigured provider fails closed instead of substituting', () => {
  const configured = providerHealth().filter((p) => p.configured);
  assert.equal(configured.length, 0, 'this test asserts the unconfigured posture');

  assert.throws(
    () => assertBindingUsable({ provider_id: 'anthropic', model_id: 'claude-test-pinned' }),
    (error: unknown) => error instanceof ArenaError && error.code === 'PROVIDER_UNCONFIGURED',
  );
});

test('M04: an UNPINNED model is refused even when the provider is configured', () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-used-for-a-real-call';
  try {
    assert.throws(
      () => assertBindingUsable({ provider_id: 'anthropic', model_id: 'UNPINNED' }),
      (error: unknown) =>
        error instanceof ArenaError && error.code === 'MODEL_BINDING_UNAVAILABLE',
    );
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('M04: a generated turn records provider, model, latency, tokens and attempts', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  try {
    const { episodeId, modelSeats } = await newEpisode();
    await pinAndReady(episodeId, modelSeats[0]);
    const seat = (await stateOf(episodeId)).seats.find(
      (s) => s.snapshot.seat_id === modelSeats[0],
    )!;

    // A stubbed transport standing in for the network, shaped exactly like a
    // real Anthropic Messages response. This proves the telemetry extraction
    // path; it is NOT evidence that a live provider call succeeded.
    const stub: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'msg_test_01',
          model: 'claude-test-pinned-20260101',
          content: [{ type: 'text', text: 'A generated statement.' }],
          usage: { input_tokens: 42, output_tokens: 17 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const generated = await generateTurn(seat, {
      system: 'sys',
      prompt: 'go',
      fetchImpl: stub,
    });

    assert.equal(generated.text, 'A generated statement.');
    assert.equal(generated.telemetry.provider_id, 'anthropic');
    assert.equal(generated.telemetry.model_id, 'claude-test-pinned-20260101');
    assert.equal(generated.telemetry.provider_request_id, 'msg_test_01');
    assert.equal(generated.telemetry.input_tokens, 42);
    assert.equal(generated.telemetry.output_tokens, 17);
    assert.equal(generated.telemetry.attempts, 1);
    assert.ok(generated.telemetry.latency_ms >= 0);
    // No pricing configured, so cost must be null rather than a fabricated 0.
    assert.equal(generated.telemetry.cost_usd, null);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('M04: cost is computed only from operator-supplied pricing', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.BOTCAST_MODEL_PRICING = JSON.stringify({
    'claude-test-pinned': { input_per_mtok: 3, output_per_mtok: 15 },
  });
  try {
    const { episodeId, modelSeats } = await newEpisode();
    await pinAndReady(episodeId, modelSeats[0]);
    const seat = (await stateOf(episodeId)).seats.find(
      (s) => s.snapshot.seat_id === modelSeats[0],
    )!;
    const stub: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'msg_test_02',
          content: [{ type: 'text', text: 'x' }],
          usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
        }),
        { status: 200 },
      );
    const generated = await generateTurn(seat, {
      system: 's',
      prompt: 'p',
      fetchImpl: stub,
    });
    assert.equal(generated.telemetry.cost_usd, 18);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.BOTCAST_MODEL_PRICING;
  }
});

test('M04: a transient provider failure retries the same binding, never another', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  try {
    const { episodeId, modelSeats } = await newEpisode();
    await pinAndReady(episodeId, modelSeats[0]);
    const seat = (await stateOf(episodeId)).seats.find(
      (s) => s.snapshot.seat_id === modelSeats[0],
    )!;

    const urls: string[] = [];
    let calls = 0;
    const stub: typeof fetch = async (input) => {
      urls.push(String(input));
      calls += 1;
      if (calls === 1) return new Response('overloaded', { status: 529 });
      return new Response(
        JSON.stringify({
          id: 'msg_retry',
          content: [{ type: 'text', text: 'recovered' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200 },
      );
    };

    const generated = await generateTurn(seat, {
      system: 's',
      prompt: 'p',
      fetchImpl: stub,
    });
    assert.equal(generated.telemetry.attempts, 2, 'retry count is recorded');
    assert.equal(urls.length, 2);
    assert.ok(urls.every((u) => u.includes('anthropic')), 'never switched provider');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('M04: an auth failure fails closed and does not publish a turn', async () => {
  process.env.ANTHROPIC_API_KEY = 'bad-key';
  try {
    const { episodeId, modelSeats } = await newEpisode();
    await pinAndReady(episodeId, modelSeats[0]);
    const seat = (await stateOf(episodeId)).seats.find(
      (s) => s.snapshot.seat_id === modelSeats[0],
    )!;
    const stub: typeof fetch = async () =>
      new Response('{"error":"unauthorized"}', { status: 401 });

    await assert.rejects(
      () => generateTurn(seat, { system: 's', prompt: 'p', fetchImpl: stub }),
      (error: unknown) =>
        error instanceof ArenaError && error.code === 'PROVIDER_UNCONFIGURED',
    );

    assert.equal((await stateOf(episodeId)).turns.length, 0, 'no turn was published');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});
