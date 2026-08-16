import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { ArenaError } from '../src/lib/contracts';
import { materialize } from '../src/lib/arena/engine';
import { executeCommand } from '../src/lib/arena/service';
import {
  cleanupTempStores,
  cmd,
  eventsOf,
  newEpisode,
  openRoundAtCrossExam,
  stateOf,
  useTempStore,
} from './helpers';

/**
 * M08 / M09 Arena-side participant ingress.
 *
 * What these prove: the Arena's half of the boundary — identity mapping,
 * non-forking reconnects, signal weighting, disclosure, and handoff records.
 *
 * What they do NOT prove, and no test here claims: that a real phone caller
 * dialled in, that Discord is connected, or that any media moved. There is no
 * SIP trunk, no LiveKit room and no adapter in this repository. A fixture
 * pretending otherwise would be mock completion.
 */

beforeEach(() => useTempStore());
after(() => cleanupTempStores());

/** Channel-scoped hash, matching CHANNEL_ID_HASH_NOTE. */
function idHash(channel: string, externalId: string): string {
  return createHash('sha256').update(`${channel}:${externalId}`).digest('hex');
}

const CALLER_NUMBER = '+14155550123';
const PHONE_IDENTITY = {
  channel: 'phone' as const,
  external_id_hash: idHash('phone', CALLER_NUMBER),
  display_label: 'Caller ••0123',
  verified: false,
};

const DISCORD_IDENTITY = {
  channel: 'discord' as const,
  external_id_hash: idHash('discord', '987654321'),
  display_label: 'listener#4821',
  verified: false,
};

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

// ------------------------------------------------ M09 gate 1: identity mapping

test('M09 gate 1: an external identity maps to exactly one canonical Participant', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));

  const state = await stateOf(episodeId);
  assert.equal(state.channel_bindings.length, 1);
  const binding = state.channel_bindings[0];
  assert.equal(binding.identity.channel, 'discord');
  assert.equal(binding.ingress_count, 1);
  assert.equal(binding.connected, true);

  // The binding produced exactly one Participant in the canonical episode.
  const participants = state.participants.filter(
    (p) => p.participant_id === binding.participant_id,
  );
  assert.equal(participants.length, 1);
  assert.equal(participants[0].channel, 'discord');
});

test('M09 gate 1: re-ingress of the same identity does not fork the participant', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));
  const first = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  // Three more arrivals, including one that tries to force a different id.
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));
  await executeCommand(
    episodeId,
    cmd('INGRESS_CHANNEL_PARTICIPANT', {
      identity: DISCORD_IDENTITY,
      participant_id: 'attacker-supplied-id',
    }),
  );

  const state = await stateOf(episodeId);
  assert.equal(state.channel_bindings.length, 1, 'still one binding');
  assert.equal(state.channel_bindings[0].participant_id, first, 'same participant');
  assert.equal(state.channel_bindings[0].ingress_count, 3, 'arrivals are counted');
  assert.equal(
    state.participants.filter((p) => p.participant_id === 'attacker-supplied-id').length,
    0,
    'an adapter cannot mint a second participant for a known identity',
  );
  assert.equal(state.participants.length, 1);
});

test('M09 gate 1: the same external id in two channels is two participants', async () => {
  const { episodeId } = await newEpisode();
  const shared = '987654321';
  await executeCommand(
    episodeId,
    cmd('INGRESS_CHANNEL_PARTICIPANT', {
      identity: { ...DISCORD_IDENTITY, external_id_hash: idHash('discord', shared) },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('INGRESS_CHANNEL_PARTICIPANT', {
      identity: {
        channel: 'slack',
        external_id_hash: idHash('slack', shared),
        display_label: 'someone-else',
        verified: false,
      },
    }),
  );

  const state = await stateOf(episodeId);
  assert.equal(state.channel_bindings.length, 2, 'hashing is channel-scoped');
  assert.notEqual(
    state.channel_bindings[0].participant_id,
    state.channel_bindings[1].participant_id,
  );
});

test('M09: a raw channel identifier is refused; only a hash may enter the ledger', async () => {
  const { episodeId } = await newEpisode();
  const error = await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('INGRESS_CHANNEL_PARTICIPANT', {
          identity: { ...PHONE_IDENTITY, external_id_hash: CALLER_NUMBER },
        }),
      ),
    'CONTRACT_VIOLATION',
  );
  assert.match(error.message, /never enter the Arena/);

  // And nothing resembling the raw number reached the log.
  assert.ok(!JSON.stringify(await eventsOf(episodeId)).includes(CALLER_NUMBER));
});

test('M09: an accepted caller identity never puts the raw number in the ledger', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  await executeCommand(
    episodeId,
    cmd('RECORD_DISCLOSURE', {
      participant_id: (await stateOf(episodeId)).channel_bindings[0].participant_id,
      channel: 'phone',
      disclosure_text: 'This call may be recorded.',
      consent: 'GRANTED',
      recording: true,
    }),
  );

  const dump = JSON.stringify(await eventsOf(episodeId));
  assert.ok(!dump.includes(CALLER_NUMBER), 'the raw number is nowhere in the log');
  assert.ok(!dump.includes('4155550123'), 'nor without formatting');
  assert.ok(dump.includes('Caller ••0123'), 'only the redacted label is stored');
});

// ------------------------------------- M09 gate 3: disconnect does not fork

test('M09 gate 3: a disconnect marks presence and destroys nothing', async () => {
  const { episodeId } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));

  const before = await stateOf(episodeId);
  const headBefore = (await eventsOf(episodeId)).length;

  await executeCommand(
    episodeId,
    cmd('DISCONNECT_CHANNEL_PARTICIPANT', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      reason: 'gateway dropped',
    }),
  );

  const after = await stateOf(episodeId);
  assert.equal(after.status, before.status, 'the episode is untouched');
  assert.equal(after.rounds.length, before.rounds.length);
  assert.equal(after.channel_bindings.length, 1, 'the binding survives');
  assert.equal(after.channel_bindings[0].connected, false);
  assert.equal(after.channel_bindings[0].last_disconnect_reason, 'gateway dropped');
  assert.equal(after.participants[0].present, false);
  assert.ok((await eventsOf(episodeId)).length > headBefore, 'the ledger only grew');
});

test('M09 gate 3: reconnect after disconnect rejoins the same episode reality', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));
  const participantId = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  await executeCommand(
    episodeId,
    cmd('DISCONNECT_CHANNEL_PARTICIPANT', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      reason: 'dropped',
    }),
  );
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));

  const state = await stateOf(episodeId);
  assert.equal(state.channel_bindings.length, 1);
  assert.equal(state.channel_bindings[0].participant_id, participantId, 'same participant');
  assert.equal(state.channel_bindings[0].connected, true);
  assert.equal(state.channel_bindings[0].last_disconnect_reason, null);
  assert.equal(state.participants.length, 1, 'no second participant appeared');
  assert.equal(state.participants[0].present, true);
});

test('M09: an unknown binding cannot be disconnected or have signals imported', async () => {
  const { episodeId } = await newEpisode();
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('DISCONNECT_CHANNEL_PARTICIPANT', {
          channel: 'discord',
          external_id_hash: idHash('discord', 'never-seen'),
        }),
      ),
    'NOT_FOUND',
  );
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('IMPORT_CHANNEL_SIGNAL', {
          channel: 'discord',
          external_id_hash: idHash('discord', 'never-seen'),
          kind: 'REACTION',
          value: '+1',
        }),
      ),
    'NOT_FOUND',
  );
});

// ------------------------------------- M09 gate 4: signals are not votes

test('M09 gate 4: an unverified reaction imports as an attributed signal, not a vote', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));

  await executeCommand(
    episodeId,
    cmd('IMPORT_CHANNEL_SIGNAL', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      kind: 'VOTE_LIKE',
      value: 'seat-a',
      // Hostile: the caller asks for the strongest weight class.
      weight_class: 'VERIFIED_HUMAN',
    }),
  );

  const signal = (await stateOf(episodeId)).channel_signals[0];
  assert.equal(
    signal.weight_class,
    'EXTERNAL_SIGNAL',
    'weight is derived from verification, not from the caller',
  );
  assert.equal(signal.participant_id, (await stateOf(episodeId)).channel_bindings[0].participant_id);
});

test('M09 gate 4: a verified identity imports as a verified human signal', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(
    episodeId,
    cmd('INGRESS_CHANNEL_PARTICIPANT', {
      identity: { ...DISCORD_IDENTITY, verified: true },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('IMPORT_CHANNEL_SIGNAL', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      kind: 'VOTE_LIKE',
      value: 'seat-a',
    }),
  );
  assert.equal((await stateOf(episodeId)).channel_signals[0].weight_class, 'VERIFIED_HUMAN');
});

// --------------------------------- M08 gate 6: recording / disclosure state

test('M08 gate 6: disclosure and recording state are logged', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  const participantId = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  await executeCommand(
    episodeId,
    cmd('RECORD_DISCLOSURE', {
      participant_id: participantId,
      channel: 'phone',
      disclosure_text: 'This call may be recorded for the episode archive.',
      consent: 'GRANTED',
      recording: true,
    }),
  );

  const disclosure = (await stateOf(episodeId)).disclosures[0];
  assert.equal(disclosure.consent, 'GRANTED');
  assert.equal(disclosure.recording, true);
  assert.equal(disclosure.channel, 'phone');
  assert.match(disclosure.disclosure_text, /may be recorded/);
  assert.ok(disclosure.recorded_sequence > 0, 'the ledger position is recorded');
});

test('M08 gate 6: recording without granted consent is refused, not merely logged', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  const participantId = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  for (const consent of ['DECLINED', 'NOT_ASKED']) {
    await expectRefusal(
      () =>
        executeCommand(
          episodeId,
          cmd('RECORD_DISCLOSURE', {
            participant_id: participantId,
            channel: 'phone',
            disclosure_text: 'Recording anyway.',
            consent,
            recording: true,
          }),
        ),
      'CAPABILITY_NOT_GRANTED',
    );
  }
  assert.equal((await stateOf(episodeId)).disclosures.length, 0, 'nothing was recorded');
});

// ------------------------------------------- M08 gate 4 (Arena side): handoff

test('M08: a handoff records both parties and the context ledger position', async () => {
  const { episodeId } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  await executeCommand(episodeId, cmd('JOIN_PARTICIPANT', { participant_id: 'human-agent' }));
  const caller = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  await executeCommand(
    episodeId,
    cmd('START_PARTICIPANT_HANDOFF', {
      handoff_id: 'ho-1',
      from_participant_id: caller,
      to_participant_id: 'human-agent',
      reason: 'escalation',
    }),
  );

  let handoff = (await stateOf(episodeId)).handoffs[0];
  assert.equal(handoff.from_participant_id, caller);
  assert.equal(handoff.to_participant_id, 'human-agent');
  assert.ok(handoff.context_from_sequence > 0, 'context is a ledger position, not a summary');
  assert.equal(handoff.accepted, false);

  await executeCommand(episodeId, cmd('ACCEPT_PARTICIPANT_HANDOFF', { handoff_id: 'ho-1' }));
  handoff = (await stateOf(episodeId)).handoffs[0];
  assert.equal(handoff.accepted, true);

  // Accepting twice is refused.
  await expectRefusal(
    () => executeCommand(episodeId, cmd('ACCEPT_PARTICIPANT_HANDOFF', { handoff_id: 'ho-1' })),
    'CONTRACT_VIOLATION',
  );
});

test('M08: a handoff to an unknown or identical participant is refused', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  const caller = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('START_PARTICIPANT_HANDOFF', {
          from_participant_id: caller,
          to_participant_id: 'nobody',
        }),
      ),
    'NOT_FOUND',
  );
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('START_PARTICIPANT_HANDOFF', {
          from_participant_id: caller,
          to_participant_id: caller,
        }),
      ),
    'CONTRACT_VIOLATION',
  );
});

// -------------------------------------------------------------------- replay

test('M08/M09: bindings, signals, disclosures and handoffs all survive replay', async () => {
  const { episodeId } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: PHONE_IDENTITY }));
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));
  const caller = (await stateOf(episodeId)).channel_bindings[0].participant_id;

  await executeCommand(
    episodeId,
    cmd('RECORD_DISCLOSURE', {
      participant_id: caller,
      channel: 'phone',
      disclosure_text: 'Recorded.',
      consent: 'GRANTED',
      recording: true,
    }),
  );
  await executeCommand(
    episodeId,
    cmd('IMPORT_CHANNEL_SIGNAL', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      kind: 'REACTION',
      value: '🔥',
    }),
  );
  await executeCommand(
    episodeId,
    cmd('DISCONNECT_CHANNEL_PARTICIPANT', {
      channel: 'discord',
      external_id_hash: DISCORD_IDENTITY.external_id_hash,
      reason: 'left',
    }),
  );
  await executeCommand(episodeId, cmd('INGRESS_CHANNEL_PARTICIPANT', { identity: DISCORD_IDENTITY }));
  await executeCommand(episodeId, cmd('JOIN_PARTICIPANT', { participant_id: 'human-agent' }));
  await executeCommand(
    episodeId,
    cmd('START_PARTICIPANT_HANDOFF', {
      handoff_id: 'ho-replay',
      from_participant_id: caller,
      to_participant_id: 'human-agent',
      reason: 'escalation',
    }),
  );
  await executeCommand(episodeId, cmd('ACCEPT_PARTICIPANT_HANDOFF', { handoff_id: 'ho-replay' }));

  const live = await stateOf(episodeId);
  const replayed = materialize(await eventsOf(episodeId));

  assert.deepEqual(replayed.channel_bindings, live.channel_bindings);
  assert.deepEqual(replayed.channel_signals, live.channel_signals);
  assert.deepEqual(replayed.disclosures, live.disclosures);
  assert.deepEqual(replayed.handoffs, live.handoffs);
  assert.deepEqual(replayed.participants, live.participants);
  // The reconnect is visible in replay as a count, not a duplicate.
  const discord = replayed.channel_bindings.find((b) => b.identity.channel === 'discord')!;
  assert.equal(discord.ingress_count, 2);
  assert.equal(discord.connected, true);
});

test('M08/M09: no adapter is connected, and nothing here claims one is', async () => {
  // Guards against a future change quietly importing a transport and letting
  // these Arena-side tests stand in for a real integration.
  const { execFileSync } = await import('node:child_process');
  const search = (pattern: string): string => {
    try {
      return execFileSync('grep', ['-rniE', pattern, 'src', '--exclude-dir=node_modules'], {
        encoding: 'utf8',
      });
    } catch {
      return '';
    }
  };
  const hits = search(`(from|require\\()\\s*['"].*(livekit|discord\\.js|@discordjs|twilio|sip\\.js)`);
  assert.equal(hits, '', `no media or channel transport may be imported:\n${hits}`);
});
