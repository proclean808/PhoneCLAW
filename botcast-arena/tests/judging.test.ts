import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ArenaError, summariseScores } from '../src/lib/contracts';
import { materialize } from '../src/lib/arena/engine';
import { blindedPanelView, identityTermsOf } from '../src/lib/arena/judging-view';
import { executeCommand } from '../src/lib/arena/service';
import {
  MOD,
  OUTSIDER,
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
 * M07 blinded judging.
 *
 * The gate: "Formal judging can hide model identity and shuffle candidate
 * order." These prove the hiding is structural — the panel view is built from
 * two fields rather than stripped from a full record, and the label-to-seat map
 * is sealed in the ledger until judging is revealed.
 */

beforeEach(() => {
  process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  useTempStore();
});
after(() => {
  delete process.env.BOTCAST_SEAL_KEY;
  cleanupTempStores();
});

async function expectRefusal(run: () => Promise<unknown>, code: string): Promise<ArenaError> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof ArenaError, `expected ArenaError, got ${String(error)}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return error;
  }
  throw new Error(`expected refusal ${code}, but the command succeeded`);
}

const JUDGES = ['judge-1', 'judge-2'];

/** Three seats each publish a distinctive turn, then judging opens. */
async function episodeWithCandidates(): Promise<{
  episodeId: string;
  judgingId: string;
  seatIds: string[];
}> {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode('Blinded Judging');
  await openRoundAtCrossExam(episodeId);

  const speakers: string[] = [];
  for (const seatId of [modelSeats[0], modelSeats[1]]) {
    await pinAndReady(episodeId, seatId);
    speakers.push(seatId);
  }
  speakers.push(moderatorSeat);

  for (const [index, seatId] of speakers.entries()) {
    await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: seatId }));
    await executeCommand(
      episodeId,
      cmd('PUBLISH_TURN', { seat_id: seatId, text: `Position number ${index + 1}.` }),
    );
    await executeCommand(episodeId, cmd('YIELD_FLOOR'));
  }

  await executeCommand(episodeId, cmd('ADVANCE_PHASE')); // JUDGING
  await executeCommand(
    episodeId,
    cmd('OPEN_JUDGING', { judging_id: 'j-1', judge_ids: JUDGES }),
  );
  return { episodeId, judgingId: 'j-1', seatIds: speakers };
}

// ------------------------------------------------------- the blind itself

test('M07: the panel view exposes only a label and text', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  const view = blindedPanelView(await stateOf(episodeId), judgingId, 'judge-1');

  assert.equal(view.candidates.length, 3);
  for (const candidate of view.candidates) {
    assert.deepEqual(
      Object.keys(candidate).sort(),
      ['candidate_ref', 'text'],
      'a blinded candidate has exactly two fields',
    );
    assert.match(candidate.candidate_ref, /^Candidate [A-Z]$/);
  }
});

test('M07: no identity of any kind appears in the blinded view', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  const state = await stateOf(episodeId);
  const view = blindedPanelView(state, judgingId, 'judge-1');
  const serialised = JSON.stringify(view);

  const terms = identityTermsOf(state);
  assert.ok(terms.length >= 6, 'there are identity terms to leak');

  const leaked = terms.filter((term) => serialised.includes(term));
  assert.deepEqual(
    leaked,
    [],
    `the panel view leaked identity: ${leaked.join(', ')}`,
  );
});

test('M07: the label-to-seat map is sealed in the ledger until reveal', async () => {
  const { episodeId, judgingId, seatIds } = await episodeWithCandidates();

  const beforeReveal = JSON.stringify(await eventsOf(episodeId));
  const opened = (await eventsOf(episodeId)).find((e) => e.type === 'JUDGING_OPENED')!;
  const payload = opened.payload as Record<string, unknown>;

  // The open event carries an envelope and a commitment, not a mapping.
  assert.ok(payload.sealed_assignment, 'an envelope is stored');
  assert.ok(payload.assignment_commitment, 'a commitment is stored');
  assert.equal(payload.assignments, undefined, 'no plaintext mapping is stored');

  // No candidate label appears next to a seat id anywhere before reveal.
  for (const seatId of seatIds) {
    for (const label of ['Candidate A', 'Candidate B', 'Candidate C']) {
      assert.ok(
        !beforeReveal.includes(`"${label}","seat_id":"${seatId}"`),
        'no label/seat pair is present before reveal',
      );
    }
  }

  // Close and reveal, then the mapping exists.
  await executeCommand(episodeId, cmd('CLOSE_JUDGING', { judging_id: judgingId }));
  await executeCommand(episodeId, cmd('REVEAL_JUDGING', { judging_id: judgingId }));

  const judging = (await stateOf(episodeId)).judging[0];
  assert.equal(judging.status, 'REVEALED');
  assert.equal(judging.assignments.length, 3);
  assert.deepEqual(
    judging.assignments.map((a) => a.seat_id).sort(),
    [...seatIds].sort(),
    'every candidate maps back to a real seat',
  );
});

test('M07: revealing while judging is still open is refused', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  const error = await expectRefusal(
    () => executeCommand(episodeId, cmd('REVEAL_JUDGING', { judging_id: judgingId })),
    'CONTRACT_VIOLATION',
  );
  assert.match(error.message, /close it first/);
  assert.equal((await stateOf(episodeId)).judging[0].assignments.length, 0);
});

test('M07: candidate order is shuffled rather than seat order', async () => {
  // A single run could coincidentally match seat order, so run several and
  // assert the assignment is not always the identity permutation.
  const permutations = new Set<string>();
  for (let run = 0; run < 12; run += 1) {
    useTempStore();
    const { episodeId, judgingId, seatIds } = await episodeWithCandidates();
    await executeCommand(episodeId, cmd('CLOSE_JUDGING', { judging_id: judgingId }));
    await executeCommand(episodeId, cmd('REVEAL_JUDGING', { judging_id: judgingId }));
    const assignments = (await stateOf(episodeId)).judging[0].assignments;
    permutations.add(
      assignments.map((a) => seatIds.indexOf(a.seat_id)).join(','),
    );
  }
  assert.ok(
    permutations.size > 1,
    `candidate order never varied across 12 runs: ${[...permutations].join(' | ')}`,
  );
});

// ------------------------------------------------------------- ballots

test('M07: a ballot naming a seat is refused', async () => {
  const { episodeId, judgingId, seatIds } = await episodeWithCandidates();
  const error = await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('CAST_BALLOT', {
          judging_id: judgingId,
          judge_id: 'judge-1',
          candidate_ref: 'Candidate A',
          seat_id: seatIds[0],
          factual: 8,
          deliberation: 7,
          entertainment: 6,
        }),
      ),
    'CONTRACT_VIOLATION',
  );
  assert.match(error.message, /would defeat the blind/);
});

test('M07: only panel judges may cast, and not twice for one candidate', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  const ballot = (extra: Record<string, unknown> = {}) => ({
    judging_id: judgingId,
    judge_id: 'judge-1',
    candidate_ref: 'Candidate A',
    factual: 8,
    deliberation: 7,
    entertainment: 6,
    ...extra,
  });

  await expectRefusal(
    () => executeCommand(episodeId, cmd('CAST_BALLOT', ballot({ judge_id: 'nobody' }), OUTSIDER)),
    'NOT_AUTHORIZED',
  );
  await executeCommand(episodeId, cmd('CAST_BALLOT', ballot()));
  await expectRefusal(
    () => executeCommand(episodeId, cmd('CAST_BALLOT', ballot())),
    'CONTRACT_VIOLATION',
  );
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('CAST_BALLOT', ballot({ candidate_ref: 'Candidate Z' })),
      ),
    'NOT_FOUND',
  );
  await expectRefusal(
    () => executeCommand(episodeId, cmd('CAST_BALLOT', ballot({ factual: 99 }))),
    'CONTRACT_VIOLATION',
  );
});

test('M07: ballots cannot be cast once judging is closed', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  await executeCommand(episodeId, cmd('CLOSE_JUDGING', { judging_id: judgingId }));
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('CAST_BALLOT', {
          judging_id: judgingId,
          judge_id: 'judge-1',
          candidate_ref: 'Candidate A',
          factual: 5,
          deliberation: 5,
          entertainment: 5,
        }),
      ),
    'CONTRACT_VIOLATION',
  );
});

test('M07: only an authorized moderator may open, close or reveal', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  for (const type of ['CLOSE_JUDGING', 'REVEAL_JUDGING'] as const) {
    await expectRefusal(
      () => executeCommand(episodeId, cmd(type, { judging_id: judgingId }, OUTSIDER)),
      'NOT_AUTHORIZED',
    );
  }
});

test('M07: judging needs at least two candidates', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: moderatorSeat }));
  await executeCommand(
    episodeId,
    cmd('PUBLISH_TURN', { seat_id: moderatorSeat, text: 'Only one voice.' }),
  );
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));
  await expectRefusal(
    () => executeCommand(episodeId, cmd('OPEN_JUDGING', { judge_ids: JUDGES })),
    'CONTRACT_VIOLATION',
  );
});

// --------------------------------------------------------------- scoring

test('M07: scores attach to seats only after reveal, and stay separable', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();

  for (const judge of JUDGES) {
    for (const [i, ref] of ['Candidate A', 'Candidate B', 'Candidate C'].entries()) {
      await executeCommand(
        episodeId,
        cmd('CAST_BALLOT', {
          judging_id: judgingId,
          judge_id: judge,
          candidate_ref: ref,
          factual: 5 + i,
          deliberation: 4 + i,
          entertainment: 3 + i,
          rationale: `${judge} on ${ref}`,
        }),
      );
    }
  }

  // Before reveal there is no seat to attribute a score to — by design.
  let judging = (await stateOf(episodeId)).judging[0];
  assert.equal(judging.ballots.length, 6);
  assert.deepEqual(summariseScores(judging), [], 'no per-seat scores before reveal');

  await executeCommand(episodeId, cmd('CLOSE_JUDGING', { judging_id: judgingId }));
  await executeCommand(episodeId, cmd('REVEAL_JUDGING', { judging_id: judgingId }));

  judging = (await stateOf(episodeId)).judging[0];
  const summaries = summariseScores(judging);
  assert.equal(summaries.length, 3);
  for (const summary of summaries) {
    assert.equal(summary.ballots, 2, 'both judges scored every candidate');
    // The three axes stay separate; there is no aggregate to read.
    assert.ok(!('total' in summary), 'no aggregate score exists');
    assert.ok(summary.factual_mean >= 5 && summary.factual_mean <= 7);
  }
  // Consensus is not required: judges may disagree and both ballots survive.
  assert.equal(judging.ballots.filter((b) => b.judge_id === 'judge-1').length, 3);
  assert.equal(judging.ballots.filter((b) => b.judge_id === 'judge-2').length, 3);
});

test('M07: the panel view never reveals which candidates another judge scored', async () => {
  const { episodeId, judgingId } = await episodeWithCandidates();
  await executeCommand(
    episodeId,
    cmd('CAST_BALLOT', {
      judging_id: judgingId,
      judge_id: 'judge-1',
      candidate_ref: 'Candidate A',
      factual: 9,
      deliberation: 9,
      entertainment: 9,
      rationale: 'JUDGE1PRIVATERATIONALE',
    }),
  );

  const state = await stateOf(episodeId);
  const otherJudge = blindedPanelView(state, judgingId, 'judge-2');
  assert.deepEqual(otherJudge.scored_by_judge, [], 'judge-2 sees none of judge-1 ballots');
  assert.ok(
    !JSON.stringify(otherJudge).includes('JUDGE1PRIVATERATIONALE'),
    'another judge rationale must not appear in the panel view',
  );

  const ownView = blindedPanelView(state, judgingId, 'judge-1');
  assert.deepEqual(ownView.scored_by_judge, ['Candidate A']);
});

// ---------------------------------------------------------------- replay

test('M07: judging survives replay, and stays sealed at a pre-reveal position', async () => {
  const { episodeId, judgingId, seatIds } = await episodeWithCandidates();
  await executeCommand(
    episodeId,
    cmd('CAST_BALLOT', {
      judging_id: judgingId,
      judge_id: 'judge-1',
      candidate_ref: 'Candidate B',
      factual: 7,
      deliberation: 6,
      entertainment: 5,
    }),
  );
  await executeCommand(episodeId, cmd('CLOSE_JUDGING', { judging_id: judgingId }));
  await executeCommand(episodeId, cmd('REVEAL_JUDGING', { judging_id: judgingId }));

  const live = await stateOf(episodeId);
  const events = await eventsOf(episodeId);
  const replayed = materialize(events);
  assert.deepEqual(replayed.judging, live.judging);

  // Point-in-time replay before the reveal shows the panel as it actually was.
  const revealSeq = events.find((e) => e.type === 'JUDGING_REVEALED')!.sequence;
  const before = materialize(events.filter((e) => e.sequence < revealSeq));
  assert.equal(before.judging[0].status, 'CLOSED');
  assert.deepEqual(before.judging[0].assignments, [], 'still blinded at that position');
  const serialised = JSON.stringify(before.judging[0]);
  for (const seatId of seatIds) {
    assert.ok(
      !serialised.includes(`"seat_id":"${seatId}"`),
      'no seat mapping is derivable before the reveal event',
    );
  }
});

test('M07: judging cannot run without a sealing key', async () => {
  const { episodeId, moderatorSeat, modelSeats } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await pinAndReady(episodeId, modelSeats[0]);
  for (const seatId of [moderatorSeat, modelSeats[0]]) {
    await executeCommand(episodeId, cmd('GRANT_FLOOR', { seat_id: seatId }));
    await executeCommand(episodeId, cmd('PUBLISH_TURN', { seat_id: seatId, text: 'A view.' }));
    await executeCommand(episodeId, cmd('YIELD_FLOOR'));
  }
  await executeCommand(episodeId, cmd('ADVANCE_PHASE'));

  delete process.env.BOTCAST_SEAL_KEY;
  try {
    // Fail closed: without a key the assignment could only be stored in clear,
    // which would mean an unblinded panel.
    await expectRefusal(
      () => executeCommand(episodeId, cmd('OPEN_JUDGING', { judge_ids: JUDGES })),
      'SEAL_UNAVAILABLE',
    );
  } finally {
    process.env.BOTCAST_SEAL_KEY = 'a'.repeat(64);
  }
  assert.equal((await stateOf(episodeId)).judging.length, 0);
});
