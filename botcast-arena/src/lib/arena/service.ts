import {
  ArenaError,
  HUMAN_PROVIDER_ID,
  type Command,
  type Episode,
  type EpisodeEvent,
  type SeatSnapshot,
} from '@/lib/contracts';
import { ArenaEngine, materialize } from './engine';
import { PERSONA_ROSTER } from './personas';
import { capabilitiesFor, describeBinding } from './gateway';
import { resolveStore, type EpisodeSummary } from './store';

const MODULE_ID = 'M02_ARENA_CONTROL_PLANE';

/** Bounded retries for a lost optimistic-concurrency race. */
const MAX_APPEND_ATTEMPTS = 5;

export const POLICY_VERSION = '1.0.1';

export interface CommandOutcome {
  events: EpisodeEvent[];
  episode: Episode;
  /** True when this command_id had already been applied. */
  replayed: boolean;
}

/** Load the authoritative episode from its durable log. */
export async function loadEpisode(episodeId: string): Promise<{
  engine: ArenaEngine;
  events: EpisodeEvent[];
}> {
  const store = resolveStore();
  const events = await store.read(episodeId);
  if (events.length === 0) {
    throw new ArenaError('NOT_FOUND', `unknown episode ${episodeId}`, MODULE_ID);
  }
  return { engine: ArenaEngine.fromEvents(events), events };
}

export async function getEpisodeState(episodeId: string): Promise<Episode> {
  const { engine } = await loadEpisode(episodeId);
  return engine.state();
}

export async function readEvents(
  episodeId: string,
  since = 0,
): Promise<{ events: EpisodeEvent[]; head: number }> {
  const store = resolveStore();
  const all = await store.read(episodeId);
  if (all.length === 0) {
    throw new ArenaError('NOT_FOUND', `unknown episode ${episodeId}`, MODULE_ID);
  }
  return { events: all.filter((e) => e.sequence > since), head: all.length };
}

export async function listEpisodes(): Promise<EpisodeSummary[]> {
  return resolveStore().list();
}

/**
 * Execute one command against the durable log.
 *
 * Idempotency is checked against persisted events rather than process memory,
 * so a duplicate delivery is still a no-op after a restart or on a different
 * instance. A lost concurrency race re-reads and retries, because the command
 * was never applied — the loser's insert failed outright.
 */
export async function executeCommand(
  episodeId: string,
  command: Command,
): Promise<CommandOutcome> {
  const store = resolveStore();

  for (let attempt = 1; attempt <= MAX_APPEND_ATTEMPTS; attempt += 1) {
    const events = await store.read(episodeId);
    if (events.length === 0) {
      throw new ArenaError('NOT_FOUND', `unknown episode ${episodeId}`, MODULE_ID);
    }

    const engine = ArenaEngine.fromEvents(events);

    const already = engine.findCommandEvents(command.command_id);
    if (already && !engine.conflictsWith(command)) {
      return { events: already, episode: engine.state(), replayed: true };
    }

    const result = engine.execute(command);

    try {
      const persisted = await store.append(episodeId, events.length, result.events);
      if (!result.ok) throw result.error;
      const next = ArenaEngine.fromEvents([...events, ...persisted]);
      return { events: persisted, episode: next.state(), replayed: false };
    } catch (error) {
      if (error instanceof ArenaError && error.code === 'CONCURRENT_MODIFICATION') {
        if (attempt === MAX_APPEND_ATTEMPTS) throw error;
        continue;
      }
      throw error;
    }
  }

  throw new ArenaError(
    'CONCURRENT_MODIFICATION',
    `could not append to episode ${episodeId} after ${MAX_APPEND_ATTEMPTS} attempts`,
    MODULE_ID,
  );
}

export interface CreateEpisodeInput {
  title: string;
  series?: string;
  max_rounds?: number;
  moderator_id?: string;
}

let counter = 0;

/**
 * Create an episode and seat the roster.
 *
 * Every seat snapshot embeds its provider binding and capability flags at
 * assignment time. That is what lets replay run later with the persona registry
 * and provider registry both unavailable — v1.0.1 lists both as forbidden
 * replay dependencies.
 */
export async function createEpisode(input: CreateEpisodeInput): Promise<Episode> {
  const store = resolveStore();
  await store.init();

  counter += 1;
  const episodeId = `ep-${Date.now().toString(36)}-${counter}`;
  const createdAt = new Date().toISOString();
  const moderatorId = input.moderator_id ?? 'moderator-1';

  const system = { actor_id: 'system', kind: 'SYSTEM' as const, display_name: 'Arena' };

  const seatSnapshots: SeatSnapshot[] = PERSONA_ROSTER.map((persona, index) => {
    const providerId = ['anthropic', 'openai', 'google'][index % 3];
    const binding = describeBinding(providerId);
    return {
      seat_id: `${episodeId}-s${index + 1}`,
      episode_id: episodeId,
      persona_id: persona.persona_id,
      persona_version: persona.version,
      participant_id: null,
      provider_id: providerId,
      // Unpinned until an operator binds a specific model. A judged round
      // refuses to run against this sentinel.
      model_id: 'UNPINNED',
      model_version: null,
      provider_account_ref: binding.accountRef,
      memory_scope: { policy: persona.memory_policy, namespaces: [] },
      tool_scope: { allowed: persona.allowed_tools, confirm_required: [] },
      channel_presence: { channels: ['web'] },
      voice_profile_ref: persona.identity_refs.voice_profile_ref ?? null,
      visual_identity_ref: persona.identity_refs.visual_identity_ref ?? null,
      capabilities: capabilitiesFor(providerId),
      policy_version: POLICY_VERSION,
      created_at: createdAt,
      participant_kind: 'MODEL',
      display_name: persona.display_name,
      disclosure_text: persona.disclosure_text,
    };
  });

  // A human moderator seat, so floor control is demonstrable with no providers.
  seatSnapshots.push({
    seat_id: `${episodeId}-moderator`,
    episode_id: episodeId,
    persona_id: 'persona.moderator',
    persona_version: '1.0.0',
    participant_id: moderatorId,
    provider_id: HUMAN_PROVIDER_ID,
    model_id: HUMAN_PROVIDER_ID,
    model_version: null,
    provider_account_ref: null,
    memory_scope: { policy: 'EPISODE_ONLY', namespaces: [] },
    tool_scope: { allowed: [], confirm_required: [] },
    channel_presence: { channels: ['web'] },
    voice_profile_ref: null,
    visual_identity_ref: null,
    capabilities: {
      streaming: false,
      tools: false,
      vision: false,
      audio: false,
      context_tokens: null,
    },
    policy_version: POLICY_VERSION,
    created_at: createdAt,
    participant_kind: 'HUMAN',
    display_name: 'Moderator',
    disclosure_text: 'Human moderator.',
  });

  const creation = [
    {
      type: 'EPISODE_CREATED' as const,
      actor: system,
      payload: {
        episode_id: episodeId,
        title: input.title,
        series: input.series ?? 'BotCast Arena',
        created_at: createdAt,
        authorized_moderators: [moderatorId],
        stop_conditions: {
          max_rounds: input.max_rounds ?? 3,
          max_wall_clock_seconds: 3600,
          max_cost_usd: 0,
        },
      },
      command_id: null,
      supersedes: null,
    },
    ...seatSnapshots.map((seat) => ({
      type: 'SEAT_ASSIGNED' as const,
      actor: system,
      payload: { seat_id: seat.seat_id, seat },
      command_id: null,
      supersedes: null,
    })),
    // Model seats start BLOCKED while their model is UNPINNED — recorded as
    // events so the blocked state is itself replayable.
    ...seatSnapshots
      .filter((seat) => seat.participant_kind === 'MODEL')
      .map((seat) => ({
        type: 'SEAT_BLOCKED' as const,
        actor: system,
        payload: {
          seat_id: seat.seat_id,
          reason: `model is UNPINNED for provider ${seat.provider_id}; bind a pinned model before judged play`,
        },
        command_id: null,
        supersedes: null,
      })),
    {
      type: 'SEAT_READY' as const,
      actor: system,
      payload: { seat_id: `${episodeId}-moderator` },
      command_id: null,
      supersedes: null,
    },
  ];

  const persisted = await store.append(episodeId, 0, creation);
  return materialize(persisted);
}
