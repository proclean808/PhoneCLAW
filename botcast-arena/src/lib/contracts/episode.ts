import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';
import { Seat } from './persona';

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
export const SEALED_PHASES: RoundPhase[] = ['SEALED_ANSWERS', 'EVIDENCE_RETRIEVAL', 'INTAKE'];

export const Participant = z.object({
  participant_id: Id,
  actor: Actor,
  /** Set once the participant occupies a seat; observers have none. */
  seat_id: Id.optional(),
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
  /** Set when a human barge-in or moderator revoked the lease early. */
  revoked_at: Iso8601.optional(),
  revoked_by: Id.optional(),
  revoke_reason: z.enum(['HUMAN_BARGE_IN', 'MODERATOR', 'TIMEOUT', 'YIELDED']).optional(),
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

export const Episode = z.object({
  episode_id: Id,
  title: z.string().min(1).max(200),
  /** AI Team Sports framing: episodes belong to a series/season. */
  series: z.string().max(120).default('BotCast Arena'),
  status: EpisodeStatus.default('DRAFT'),
  created_at: Iso8601,
  started_at: Iso8601.optional(),
  concluded_at: Iso8601.optional(),
  seats: z.array(Seat).default([]),
  participants: z.array(Participant).default([]),
  rounds: z.array(Round).default([]),
  current_round_id: Id.optional(),
  floor: FloorLease.nullable().default(null),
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
  derived_from_sequence: Sequence.or(z.literal(0)).default(0),
});
export type Episode = z.infer<typeof Episode>;
