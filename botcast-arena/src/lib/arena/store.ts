import { ArenaError, type Episode, type Seat } from '@/lib/contracts';
import { ArenaEngine } from './engine';
import { PERSONA_ROSTER } from './personas';
import { assertBindingUsable } from './gateway';

/**
 * Process-local episode store.
 *
 * KNOWN LIMITATION, stated plainly because the build contract forbids inferred
 * success: on Vercel's serverless runtime each instance has its own memory and
 * cold starts discard it. This satisfies the M02 gates for floor control and
 * idempotency, but NOT "episode state survives client disconnect/reconnect" —
 * that gate stays open until a Postgres-compatible store is wired in.
 *
 * The globalThis pin keeps state stable across Next.js dev hot reloads.
 */
const globalStore = globalThis as unknown as {
  __botcastEpisodes?: Map<string, ArenaEngine>;
};

const episodes: Map<string, ArenaEngine> =
  globalStore.__botcastEpisodes ?? (globalStore.__botcastEpisodes = new Map());

export function listEngines(): ArenaEngine[] {
  return [...episodes.values()];
}

export function getEngine(episodeId: string): ArenaEngine {
  const engine = episodes.get(episodeId);
  if (!engine) {
    throw new ArenaError('NOT_FOUND', `unknown episode ${episodeId}`, 'M02_ARENA_CONTROL_PLANE');
  }
  return engine;
}

let counter = 0;

export interface CreateEpisodeInput {
  title: string;
  series?: string;
  max_rounds?: number;
}

/**
 * Create an episode seeded with the AI Team Sports roster.
 *
 * Each model seat is checked against the gateway at assignment time. With no
 * credentials present every model seat lands BLOCKED with a stated reason —
 * which is the correct, visible outcome rather than a seat that pretends to be
 * ready and fails mid-turn.
 */
export function createEpisode(input: CreateEpisodeInput): ArenaEngine {
  counter += 1;
  const episodeId = `ep-${Date.now().toString(36)}-${counter}`;
  const createdAt = new Date().toISOString();

  const seats: Seat[] = PERSONA_ROSTER.map((persona, index) => {
    const binding = {
      provider: ['anthropic', 'openai', 'google'][index % 3],
      model_id: 'UNPINNED',
      byok: false,
      fallback_policy: 'FAIL_CLOSED' as const,
      explicit_alternates: [],
    };
    let status: Seat['status'] = 'SEATED';
    let blockedReason: string | undefined;
    try {
      assertBindingUsable(binding);
    } catch (error) {
      status = 'BLOCKED';
      blockedReason =
        error instanceof ArenaError ? error.message : 'binding check failed';
    }
    return {
      seat_id: `${episodeId}-s${index + 1}`,
      episode_id: episodeId,
      persona_id: persona.persona_id,
      persona_version: persona.version,
      provider_binding: binding,
      participant_kind: 'MODEL' as const,
      status,
      blocked_reason: blockedReason,
      tool_scope: [],
      memory_scope: persona.memory_policy,
      channel_presence: ['web'],
    };
  });

  // A human moderator seat, so floor control is demonstrable without providers.
  seats.push({
    seat_id: `${episodeId}-moderator`,
    episode_id: episodeId,
    persona_id: 'persona.moderator',
    persona_version: '1.0.0',
    participant_kind: 'HUMAN',
    status: 'READY',
    tool_scope: [],
    memory_scope: 'EPISODE_ONLY',
    channel_presence: ['web'],
  });

  const episode: Episode = {
    episode_id: episodeId,
    title: input.title,
    series: input.series ?? 'BotCast Arena',
    status: 'DRAFT',
    created_at: createdAt,
    seats: [],
    participants: [],
    rounds: [],
    floor: null,
    stop_conditions: {
      max_rounds: input.max_rounds ?? 3,
      max_wall_clock_seconds: 3600,
      max_cost_usd: 0,
    },
    kill_switches: { episode: false, seats: [], providers: [], tools: [] },
    derived_from_sequence: 0,
  };

  const engine = new ArenaEngine(episode);
  const system = { actor_id: 'system', kind: 'SYSTEM' as const, display_name: 'Arena' };
  engine.ledger.append('EPISODE_CREATED', system, { title: episode.title });

  for (const [index, seat] of seats.entries()) {
    engine.execute({
      command_id: `${episodeId}-seat-${index}`,
      type: 'ASSIGN_SEAT',
      actor: system,
      payload: { seat },
    });
  }

  episodes.set(episodeId, engine);
  return engine;
}
