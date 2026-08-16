import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ArenaError, DANGEROUS_CAPABILITY_CLASSES, isDangerousClass } from '../src/lib/contracts';
import { materialize } from '../src/lib/arena/engine';
import { executeCommand } from '../src/lib/arena/service';
import {
  MOD,
  OUTSIDER,
  cleanupTempStores,
  cmd,
  eventsOf,
  newEpisode,
  openRoundAtCrossExam,
  stateOf,
  useTempStore,
} from './helpers';

/**
 * M10 acceptance evidence — tool scoping and A2A observer elevation.
 *
 * Covers gates 1, 2 and 3. Gate 4 ("one external MCP tool and one remote agent
 * can participate without changing Arena core") is NOT covered here and is
 * recorded BLOCKED: it needs a real MCP server and a real remote agent, and a
 * fixture standing in for either would be exactly the mock completion the build
 * directive forbids.
 */

beforeEach(() => useTempStore());
after(() => cleanupTempStores());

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

/** Register a tool and return its id. */
async function registerTool(
  episodeId: string,
  toolId: string,
  capabilityClass: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  await executeCommand(
    episodeId,
    cmd('REGISTER_TOOL', {
      tool_id: toolId,
      title: toolId,
      capability_class: capabilityClass,
      side_effect: 'READ_ONLY',
      ...extra,
    }),
  );
  return toolId;
}

const AGENT_CARD = {
  agent_id: 'agent.remote-1',
  name: 'Remote Analyst',
  url: 'https://example.invalid/a2a',
  version: '0.1.0',
  declared_capabilities: ['search', 'summarise'],
  provided_by: 'test',
};

// ------------------------------------------------------------- Gate 1: scope

test('M10 gate 1: an ungranted tool is refused and the refusal is recorded', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');

  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REQUEST_TOOL_INVOCATION', {
          seat_id: moderatorSeat,
          tool_id: 'tool.search',
          invocation_id: 'inv-1',
          args: { q: 'anything' },
        }),
      ),
    'CAPABILITY_NOT_GRANTED',
  );

  // Gate 1 is "permission-scoped AND auditable": the denial is a record, not
  // an absence a reader has to infer.
  const state = await stateOf(episodeId);
  assert.equal(state.tool_invocations.length, 1);
  assert.equal(state.tool_invocations[0].status, 'DENIED');
  assert.match(state.tool_invocations[0].denied_reason!, /no grant for tool/);
  assert.ok(state.tool_invocations[0].args_hash.length === 64, 'arguments are hashed');
});

test('M10 gate 1: a granted tool runs and every step is auditable', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.search'], confirm_required: [] },
    }),
  );

  await executeCommand(
    episodeId,
    cmd('REQUEST_TOOL_INVOCATION', {
      seat_id: moderatorSeat,
      tool_id: 'tool.search',
      invocation_id: 'inv-ok',
      args: { q: 'evidence' },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('RECORD_TOOL_RESULT', {
      invocation_id: 'inv-ok',
      result: { hits: 3 },
      result_summary: '3 hits',
    }),
  );

  const state = await stateOf(episodeId);
  const invocation = state.tool_invocations.find((i) => i.invocation_id === 'inv-ok')!;
  assert.equal(invocation.status, 'RECORDED');
  assert.equal(invocation.seat_id, moderatorSeat);
  assert.equal(invocation.requested_by.actor_id, MOD.actor_id);
  assert.equal(invocation.result_hash!.length, 64);
  assert.ok(invocation.requested_sequence > 0);

  // The whole chain is in the ledger, attributable to an actor.
  const types = (await eventsOf(episodeId)).map((e) => e.type);
  assert.ok(types.includes('TOOL_REGISTERED'));
  assert.ok(types.includes('TOOL_INVOCATION_REQUESTED'));
  assert.ok(types.includes('TOOL_RESULT_RECORDED'));
});

test('M10 gate 1: argument and result hashes are content-stable, not order-dependent', async () => {
  const { hashJson } = await import('../src/lib/arena/engine');
  assert.equal(hashJson({ a: 1, b: 2 }), hashJson({ b: 2, a: 1 }), 'key order does not matter');
  assert.notEqual(hashJson({ a: 1 }), hashJson({ a: 2 }), 'content does matter');
  assert.equal(hashJson({ a: 1 }).length, 64);
});

test('M10 gate 1: an unregistered tool cannot be invoked', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REQUEST_TOOL_INVOCATION', {
          seat_id: moderatorSeat,
          tool_id: 'tool.ghost',
          invocation_id: 'inv-ghost',
        }),
      ),
    'NOT_FOUND',
  );
});

test('M10 gate 1: only an authorized moderator may register a tool', async () => {
  const { episodeId } = await newEpisode();
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd(
          'REGISTER_TOOL',
          { tool_id: 'tool.sneak', capability_class: 'read_only' },
          OUTSIDER,
        ),
      ),
    'NOT_AUTHORIZED',
  );
});

test('M10 gate 1: a killed tool is refused even when granted', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.search'], confirm_required: [] },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('ENGAGE_KILL_SWITCH', { scope: 'tool', target: 'tool.search' }),
  );

  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REQUEST_TOOL_INVOCATION', {
          seat_id: moderatorSeat,
          tool_id: 'tool.search',
          invocation_id: 'inv-killed',
        }),
      ),
    'KILL_SWITCH_ENGAGED',
  );
});

// ------------------------------------------------- Gate 3: dangerous classes

test('M10 gate 3: every dangerous class is refused to a seat that merely lists it', async () => {
  for (const dangerous of DANGEROUS_CAPABILITY_CLASSES) {
    const { episodeId, moderatorSeat } = await newEpisode(`Dangerous ${dangerous}`);
    await openRoundAtCrossExam(episodeId);
    const toolId = `tool.${dangerous}`;
    await registerTool(episodeId, toolId, dangerous);

    // Scope granted by a NON-moderator: present, but without authority.
    await executeCommand(
      episodeId,
      cmd(
        'CHANGE_SEAT_SCOPE',
        { seat_id: moderatorSeat, tool_scope: { allowed: [toolId], confirm_required: [] } },
        OUTSIDER,
      ),
    );

    const error = await expectRefusal(
      () =>
        executeCommand(
          episodeId,
          cmd('REQUEST_TOOL_INVOCATION', {
            seat_id: moderatorSeat,
            tool_id: toolId,
            invocation_id: `inv-${dangerous}`,
          }),
        ),
      'DANGEROUS_CAPABILITY_REFUSED',
    );
    assert.match(error.message, new RegExp(dangerous));
  }
});

test('M10 gate 3: a dangerous tool always requires confirmation, even if registered without it', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  // Registered explicitly asking for no confirmation — the engine overrides.
  await registerTool(episodeId, 'tool.shell', 'shell', { requires_confirmation: false });

  const state = await stateOf(episodeId);
  const tool = state.tools.find((t) => t.tool_id === 'tool.shell')!;
  assert.equal(tool.requires_confirmation, true, 'a dangerous tool cannot opt out');
});

test('M10 gate 3: a moderator-granted dangerous tool still needs explicit confirmation', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.fs', 'filesystem');
  // Granted by an authorized moderator this time.
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.fs'], confirm_required: [] },
    }),
  );

  await executeCommand(
    episodeId,
    cmd('REQUEST_TOOL_INVOCATION', {
      seat_id: moderatorSeat,
      tool_id: 'tool.fs',
      invocation_id: 'inv-fs',
      args: { path: '/tmp' },
    }),
  );

  let state = await stateOf(episodeId);
  assert.equal(
    state.tool_invocations.find((i) => i.invocation_id === 'inv-fs')!.status,
    'AWAITING_CONFIRMATION',
  );

  // Running it before confirmation is refused.
  await expectRefusal(
    () =>
      executeCommand(episodeId, cmd('RECORD_TOOL_RESULT', { invocation_id: 'inv-fs', result: {} })),
    'TOOL_CONFIRMATION_REQUIRED',
  );

  // An outsider cannot confirm.
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('CONFIRM_TOOL_INVOCATION', { invocation_id: 'inv-fs' }, OUTSIDER),
      ),
    'NOT_AUTHORIZED',
  );

  await executeCommand(episodeId, cmd('CONFIRM_TOOL_INVOCATION', { invocation_id: 'inv-fs' }));
  await executeCommand(
    episodeId,
    cmd('RECORD_TOOL_RESULT', { invocation_id: 'inv-fs', result: { ok: true } }),
  );

  state = await stateOf(episodeId);
  const invocation = state.tool_invocations.find((i) => i.invocation_id === 'inv-fs')!;
  assert.equal(invocation.status, 'RECORDED');
  assert.equal(invocation.confirmed_by!.actor_id, MOD.actor_id);
});

test('M10 gate 3: no seat is created with a dangerous tool in scope by default', async () => {
  const { episodeId } = await newEpisode();
  const state = await stateOf(episodeId);
  for (const seat of state.seats) {
    for (const toolId of seat.tool_scope.allowed) {
      assert.ok(
        !isDangerousClass(toolId.replace(/^tool\./, '')),
        `seat ${seat.snapshot.seat_id} must not ship with ${toolId}`,
      );
    }
    assert.deepEqual(seat.tool_scope.allowed, [], 'seats start with no tool grants at all');
  }
});

// --------------------------------------------- Gate 2: A2A observer elevation

test('M10 gate 2: intake makes a remote agent an observer, never a participant', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(episodeId, cmd('INTAKE_A2A_AGENT', { card: AGENT_CARD }));

  const state = await stateOf(episodeId);
  assert.equal(state.a2a_agents.length, 1);
  assert.equal(state.a2a_agents[0].role, 'OBSERVER');
  assert.equal(state.a2a_agents[0].seat_id, null, 'an observer holds no seat');
  assert.equal(state.a2a_agents[0].elevated_by, null);
});

test('M10 gate 2: intake cannot smuggle a participant role through the card', async () => {
  const { episodeId } = await newEpisode();
  await executeCommand(
    episodeId,
    cmd('INTAKE_A2A_AGENT', {
      card: AGENT_CARD,
      // Hostile extras: none of these may influence the resulting role.
      role: 'PARTICIPANT',
      elevated: true,
      seat_id: `${episodeId}-moderator`,
    }),
  );
  const state = await stateOf(episodeId);
  assert.equal(state.a2a_agents[0].role, 'OBSERVER');
  assert.equal(state.a2a_agents[0].seat_id, null);
});

test('M10 gate 2: an observer agent may not invoke tools', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.search'], confirm_required: [] },
    }),
  );
  await executeCommand(episodeId, cmd('INTAKE_A2A_AGENT', { card: AGENT_CARD }));

  // Even with the seat fully granted, the agent identity is still an observer.
  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REQUEST_TOOL_INVOCATION', {
          seat_id: moderatorSeat,
          tool_id: 'tool.search',
          invocation_id: 'inv-observer',
          agent_id: AGENT_CARD.agent_id,
        }),
      ),
    'OBSERVER_NOT_ELEVATED',
  );
});

test('M10 gate 2: only an authorized moderator may elevate, and elevation names a seat', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await executeCommand(episodeId, cmd('INTAKE_A2A_AGENT', { card: AGENT_CARD }));

  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd(
          'ELEVATE_A2A_AGENT',
          { agent_id: AGENT_CARD.agent_id, seat_id: moderatorSeat },
          OUTSIDER,
        ),
      ),
    'NOT_AUTHORIZED',
  );

  // Elevation without a seat is refused: actions must stay attributable.
  await expectRefusal(
    () => executeCommand(episodeId, cmd('ELEVATE_A2A_AGENT', { agent_id: AGENT_CARD.agent_id })),
    'CONTRACT_VIOLATION',
  );

  await executeCommand(
    episodeId,
    cmd('ELEVATE_A2A_AGENT', { agent_id: AGENT_CARD.agent_id, seat_id: moderatorSeat }),
  );
  const state = await stateOf(episodeId);
  assert.equal(state.a2a_agents[0].role, 'PARTICIPANT');
  assert.equal(state.a2a_agents[0].seat_id, moderatorSeat);
  assert.equal(state.a2a_agents[0].elevated_by!.actor_id, MOD.actor_id);
});

test('M10 gate 2: an elevated agent may invoke a granted tool, and demotion revokes it', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.search'], confirm_required: [] },
    }),
  );
  await executeCommand(episodeId, cmd('INTAKE_A2A_AGENT', { card: AGENT_CARD }));
  await executeCommand(
    episodeId,
    cmd('ELEVATE_A2A_AGENT', { agent_id: AGENT_CARD.agent_id, seat_id: moderatorSeat }),
  );

  await executeCommand(
    episodeId,
    cmd('REQUEST_TOOL_INVOCATION', {
      seat_id: moderatorSeat,
      tool_id: 'tool.search',
      invocation_id: 'inv-elevated',
      agent_id: AGENT_CARD.agent_id,
    }),
  );
  assert.equal(
    (await stateOf(episodeId)).tool_invocations.find((i) => i.invocation_id === 'inv-elevated')!
      .status,
    'APPROVED',
  );

  // Demotion puts it back to observer and the next call is refused again.
  await executeCommand(
    episodeId,
    cmd('DEMOTE_A2A_AGENT', { agent_id: AGENT_CARD.agent_id, reason: 'misbehaved' }),
  );
  const demoted = (await stateOf(episodeId)).a2a_agents[0];
  assert.equal(demoted.role, 'OBSERVER');
  assert.equal(demoted.seat_id, null);
  assert.equal(demoted.demoted_reason, 'misbehaved');

  await expectRefusal(
    () =>
      executeCommand(
        episodeId,
        cmd('REQUEST_TOOL_INVOCATION', {
          seat_id: moderatorSeat,
          tool_id: 'tool.search',
          invocation_id: 'inv-after-demote',
          agent_id: AGENT_CARD.agent_id,
        }),
      ),
    'OBSERVER_NOT_ELEVATED',
  );
});

// ------------------------------------------------------------------- replay

test('M10: tool registry, invocations and agent roles all survive replay', async () => {
  const { episodeId, moderatorSeat } = await newEpisode();
  await openRoundAtCrossExam(episodeId);
  await registerTool(episodeId, 'tool.search', 'network_read');
  await registerTool(episodeId, 'tool.fs', 'filesystem');
  await executeCommand(
    episodeId,
    cmd('CHANGE_SEAT_SCOPE', {
      seat_id: moderatorSeat,
      tool_scope: { allowed: ['tool.search', 'tool.fs'], confirm_required: [] },
    }),
  );
  await executeCommand(episodeId, cmd('INTAKE_A2A_AGENT', { card: AGENT_CARD }));
  await executeCommand(
    episodeId,
    cmd('ELEVATE_A2A_AGENT', { agent_id: AGENT_CARD.agent_id, seat_id: moderatorSeat }),
  );
  await executeCommand(
    episodeId,
    cmd('REQUEST_TOOL_INVOCATION', {
      seat_id: moderatorSeat,
      tool_id: 'tool.search',
      invocation_id: 'inv-replay',
      args: { q: 'x' },
    }),
  );
  await executeCommand(
    episodeId,
    cmd('RECORD_TOOL_RESULT', { invocation_id: 'inv-replay', result: { n: 1 } }),
  );
  // A denial too, so replay has to reproduce refusals as well as successes.
  await executeCommand(
    episodeId,
    cmd('REQUEST_TOOL_INVOCATION', {
      seat_id: moderatorSeat,
      tool_id: 'tool.fs',
      invocation_id: 'inv-replay-fs',
    }),
  ).catch(() => undefined);

  const live = await stateOf(episodeId);
  const replayed = materialize(await eventsOf(episodeId));

  assert.deepEqual(replayed.tools, live.tools);
  assert.deepEqual(replayed.tool_invocations, live.tool_invocations);
  assert.deepEqual(replayed.a2a_agents, live.a2a_agents);
  assert.equal(replayed.a2a_agents[0].role, 'PARTICIPANT');
  assert.ok(
    replayed.tool_invocations.some((i) => i.status === 'RECORDED'),
    'a successful invocation replays',
  );
});
