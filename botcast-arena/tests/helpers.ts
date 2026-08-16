import type { Actor, Episode, Seat } from '../src/lib/contracts';
import { ArenaEngine } from '../src/lib/arena/engine';

export const MOD: Actor = {
  actor_id: 'mod-1',
  kind: 'MODERATOR',
  display_name: 'Moderator',
};

export const SYSTEM: Actor = {
  actor_id: 'system',
  kind: 'SYSTEM',
  display_name: 'Arena',
};

let n = 0;
export function nextId(prefix: string): string {
  n += 1;
  return `${prefix}-${n}`;
}

function seat(id: string, personaId: string): Seat {
  return {
    seat_id: id,
    episode_id: 'ep-test',
    persona_id: personaId,
    persona_version: '1.0.0',
    participant_kind: 'MODEL',
    status: 'READY',
    tool_scope: [],
    memory_scope: 'EPISODE_ONLY',
    channel_presence: ['web'],
  };
}

/**
 * A two-seat episode with both seats READY, so floor-control behavior can be
 * tested without any provider credentials.
 */
export function buildEngine(): { engine: ArenaEngine; seatA: string; seatB: string } {
  const episode: Episode = {
    episode_id: 'ep-test',
    title: 'Acceptance Episode',
    series: 'BotCast Arena',
    status: 'DRAFT',
    created_at: new Date().toISOString(),
    seats: [],
    participants: [],
    rounds: [],
    floor: null,
    stop_conditions: { max_rounds: 3, max_wall_clock_seconds: 3600, max_cost_usd: 0 },
    kill_switches: { episode: false, seats: [], providers: [], tools: [] },
    derived_from_sequence: 0,
  };

  const engine = new ArenaEngine(episode);
  engine.ledger.append('EPISODE_CREATED', SYSTEM, { title: episode.title });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'ASSIGN_SEAT',
    actor: SYSTEM,
    payload: { seat: seat('seat-a', 'persona.vector') },
  });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'ASSIGN_SEAT',
    actor: SYSTEM,
    payload: { seat: seat('seat-b', 'persona.quill') },
  });

  return { engine, seatA: 'seat-a', seatB: 'seat-b' };
}

/** Drive an engine to a phase where public turns are permitted. */
export function openRoundAtCrossExam(engine: ArenaEngine): void {
  engine.execute({ command_id: nextId('cmd'), type: 'START_EPISODE', actor: MOD, payload: {} });
  engine.execute({
    command_id: nextId('cmd'),
    type: 'OPEN_ROUND',
    actor: MOD,
    payload: { topic: 'Is the floor deterministic?' },
  });
  for (let i = 0; i < 5; i += 1) {
    engine.execute({ command_id: nextId('cmd'), type: 'ADVANCE_PHASE', actor: MOD, payload: {} });
  }
}
