import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';
import { DerivedSeat } from './persona';
import { A2AAgentRecord, ToolDescriptor, ToolInvocation } from './tools';
import { ChannelBinding, ChannelSignal, DisclosureRecord, HandoffRecord } from './channels';
import { JudgingRoundRecord } from './judging';

/**
 * M02_ARENA_CONTROL_PLANE contracts — the authoritative episode.
 *
 * Everything external (Discord, phone, X, a browser tab) is an adapter onto
 * this object. Adapters never hold an alternate reality.
 */

export const EpisodeStatus = z.enum([
  'DRAFT',
  'LIVE',
  'PAUSED',
  'CONCLUDED',
  'ABORTED',
]);
export type EpisodeStatus = z.infer<typeof EpisodeStatus>;

/**
 * Round phases follow M07's default_protocol. Ordering is meaningful:
 * the engine only advances forward, so a sealed round can never be re-opened
 * after reveal.
 */
export const RoundPhase = z.enum([
  'INTAKE',
  'EVIDENCE_RETRIEVAL',
  'SEALED_ANSWERS',
  'CLAIM_EXTRACTION',
  'CONTRADICTION_GRAPH',
  'CROSS_EXAMINATION',
  'JUDGING',
  'AUDIENCE_INTERVENTION',
  'FINAL_ANSWERS',
  'EXPORT',
]);
export type RoundPhase = z.infer<typeof RoundPhase>;

export const ROUND_PHASE_ORDER: RoundPhase[] = [
  'INTAKE',
  'EVIDENCE_RETRIEVAL',
  'SEALED_ANSWERS',
  'CLAIM_EXTRACTION',
  'CONTRADICTION_GRAPH',
  'CROSS_EXAMINATION',
  'JUDGING',
  'AUDIENCE_INTERVENTION',
  'FINAL_ANSWERS',
  'EXPORT',
];

/** Phases during which sealed answers must not be revealed to other seats. */
export const SEALED_PHASES: RoundPhase[] = [
  'INTAKE',
  'EVIDENCE_RETRIEVAL',
  'SEALED_ANSWERS',
];

export const Participant = z.object({
  participant_id: Id,
  actor: Actor,
  /** Set once the participant occupies a seat; observers have none. */
  seat_id: Id.nullable().default(null),
  present: z.boolean().default(true),
  joined_at: Iso8601,
  /** Which surface they arrived through. Web, discord, sip, a2a, … */
  channel: z.string().default('web'),
});
export type Participant = z.infer<typeof Participant>;

/**
 * Floor lease — the deterministic core. Model output is nondeterministic;
 * who is allowed to speak is not.
 */
export const FloorLease = z.object({
  lease_id: Id,
  seat_id: Id,
  granted_at: Iso8601,
  expires_at: Iso8601,
  /** Advisory label for the UI: what this speaking turn is for. */
  purpose: z.string().max(120).default('turn'),
  revoked_at: Iso8601.optional(),
  revoked_by: Id.optional(),
  revoke_reason: z
    .enum(['HUMAN_BARGE_IN', 'MODERATOR', 'TIMEOUT', 'YIELDED'])
    .optional(),
});
export type FloorLease = z.infer<typeof FloorLease>;

export const Round = z.object({
  round_id: Id,
  index: z.number().int().nonnegative(),
  topic: z.string().min(1).max(600),
  phase: RoundPhase.default('INTAKE'),
  opened_at: Iso8601,
  closed_at: Iso8601.optional(),
});
export type Round = z.infer<typeof Round>;

export const StopConditions = z.object({
  max_rounds: z.number().int().positive().default(3),
  max_wall_clock_seconds: z.number().int().positive().default(3600),
  max_cost_usd: z.number().nonnegative().default(0),
});
export type StopConditions = z.infer<typeof StopConditions>;

/**
 * A published turn, reconstructed from TURN_PUBLISHED events.
 *
 * Telemetry is recorded only when actually measured — the architecture
 * principles forbid fake telemetry, so these are nullable rather than zeroed.
 */
export const PublishedTurn = z.object({
  sequence: Sequence,
  seat_id: Id,
  round_id: Id,
  text: z.string(),
  published_at: Iso8601,
  provider_id: z.string().nullable(),
  model_id: z.string().nullable(),
  model_version: z.string().nullable(),
  provider_request_id: z.string().nullable(),
  latency_ms: z.number().nullable(),
  input_tokens: z.number().nullable(),
  output_tokens: z.number().nullable(),
  cost_usd: z.number().nullable(),
  attempts: z.number().int().nonnegative().default(1),
  /** True when this turn has been superseded by an APPROVED correction. */
  superseded: z.boolean().default(false),
});
export type PublishedTurn = z.infer<typeof PublishedTurn>;

export const CorrectionStatus = z.enum(['PROPOSED', 'APPROVED', 'REJECTED']);
export type CorrectionStatus = z.infer<typeof CorrectionStatus>;

/**
 * M06 correction lineage.
 *
 * A proposal changes nothing. Only an APPROVED correction supersedes its
 * target, and only an authorized moderator can approve one. The whole chain
 * stays in the ledger so the authority for any change to derived truth is
 * inspectable.
 */
export const CorrectionRecord = z.object({
  correction_id: Id,
  /** Ledger sequence of the event being corrected. */
  target_sequence: Sequence,
  proposed_by: Actor,
  proposed_at: Iso8601,
  proposed_sequence: Sequence,
  note: z.string(),
  /** Replacement text for the target, when the target is a published turn. */
  replacement_text: z.string().nullable().default(null),
  status: CorrectionStatus,
  decided_by: Actor.nullable().default(null),
  decided_at: Iso8601.nullable().default(null),
  decided_sequence: Sequence.nullable().default(null),
  decision_reason: z.string().nullable().default(null),
});
export type CorrectionRecord = z.infer<typeof CorrectionRecord>;

/**
 * A sealed answer as it exists in derived state.
 *
 * Before reveal this carries a commitment and an opaque envelope and nothing
 * else — there is no plaintext anywhere in the system to leak. `text` is
 * populated only by SEALED_ANSWERS_REVEALED.
 */
export const SealedAnswerRecord = z.object({
  seat_id: Id,
  round_id: Id,
  commitment: z.string(),
  envelope: z.object({
    alg: z.string(),
    iv: z.string(),
    ct: z.string(),
    tag: z.string(),
  }),
  submitted_sequence: Sequence,
  revealed: z.boolean(),
  text: z.string().nullable(),
});
export type SealedAnswerRecord = z.infer<typeof SealedAnswerRecord>;

export const Episode = z.object({
  episode_id: Id,
  title: z.string().min(1).max(200),
  /** AI Team Sports framing: episodes belong to a series/season. */
  series: z.string().max(120).default('BotCast Arena'),
  status: EpisodeStatus.default('DRAFT'),
  created_at: Iso8601,
  started_at: Iso8601.optional(),
  concluded_at: Iso8601.optional(),
  /**
   * Actor ids permitted to approve or reject corrections. Recorded on
   * EPISODE_CREATED so the authority set is itself replayable and cannot be
   * widened by editing config after the fact.
   */
  authorized_moderators: z.array(Id).default([]),
  seats: z.array(DerivedSeat).default([]),
  participants: z.array(Participant).default([]),
  rounds: z.array(Round).default([]),
  current_round_id: Id.optional(),
  floor: FloorLease.nullable().default(null),
  turns: z.array(PublishedTurn).default([]),
  corrections: z.array(CorrectionRecord).default([]),
  sealed_answers: z.array(SealedAnswerRecord).default([]),
  /** M10: tools registered for this episode, and every invocation attempted. */
  tools: z.array(ToolDescriptor).default([]),
  tool_invocations: z.array(ToolInvocation).default([]),
  a2a_agents: z.array(A2AAgentRecord).default([]),
  /** M08/M09: external identity → canonical participant, and what arrived. */
  channel_bindings: z.array(ChannelBinding).default([]),
  channel_signals: z.array(ChannelSignal).default([]),
  disclosures: z.array(DisclosureRecord).default([]),
  handoffs: z.array(HandoffRecord).default([]),
  /** M07: blinded judging rounds, sealed until revealed. */
  judging: z.array(JudgingRoundRecord).default([]),
  stop_conditions: StopConditions,
  /** Kill switches, per M02 build list. Engaged switches fail closed. */
  kill_switches: z
    .object({
      episode: z.boolean().default(false),
      seats: z.array(Id).default([]),
      providers: z.array(z.string()).default([]),
      tools: z.array(Id).default([]),
    })
    .default({ episode: false, seats: [], providers: [], tools: [] }),
  /** Ledger position this materialized view was derived from. */
  derived_from_sequence: z.number().int().nonnegative().default(0),
});
export type Episode = z.infer<typeof Episode>;

/**
 * The payload of EPISODE_CREATED.
 *
 * Carries the whole episode shell so replay can start from genuinely empty
 * state — v1.0.1 forbids consulting any seed or registry to rebuild history.
 */
export const EpisodeCreatedPayload = z.object({
  episode_id: Id,
  title: z.string().min(1).max(200),
  series: z.string().max(120),
  created_at: Iso8601,
  authorized_moderators: z.array(Id),
  stop_conditions: StopConditions,
});
export type EpisodeCreatedPayload = z.infer<typeof EpisodeCreatedPayload>;
