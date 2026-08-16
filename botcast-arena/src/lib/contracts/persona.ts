import { z } from 'zod';
import { Id, Iso8601, SemVer } from './primitives';

/**
 * M05_PERSONA_SEAT_REGISTRY contracts — build contract v1.0.1.
 *
 * The v1.0.1 rule that shapes this file:
 *
 *   "The registry may serve current-state queries, but historical Episode
 *    reconstruction must never depend on current registry state. Every Seat
 *    assignment event embeds the complete immutable Seat snapshot."
 *
 * So there are two seat types here, and the distinction is load-bearing:
 *
 *   SeatSnapshot — immutable historical record embedded in SEAT_ASSIGNED.
 *   DerivedSeat  — current state, computed by folding follow-on events over
 *                  the snapshot. Never persisted as truth.
 */

export const MemoryPolicy = z.enum([
  'NONE',
  'EPISODE_ONLY',
  'SERIES_SCOPED',
  'PERSISTENT',
]);
export type MemoryPolicy = z.infer<typeof MemoryPolicy>;

export const PersonaPack = z.object({
  persona_id: Id,
  version: SemVer,
  display_name: z.string().min(1).max(120),
  tagline: z.string().max(240).default(''),
  /** Team identity for the AI Team Sports framing. */
  team: z.string().max(80).optional(),
  behavior: z.object({
    debate_strategy: z.string().max(2000),
    temperament: z.string().max(240),
    /** Style guidance only. Never a licence to misstate evidence. */
    voice_notes: z.string().max(1000).default(''),
  }),
  identity_refs: z
    .object({
      avatar_url: z.string().url().optional(),
      voice_profile_ref: z.string().max(240).optional(),
      visual_identity_ref: z.string().max(240).optional(),
      accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    })
    .default({}),
  allowed_tools: z.array(Id).default([]),
  memory_policy: MemoryPolicy.default('EPISODE_ONLY'),
  /** Shown to audiences and callers. Required — never an optional courtesy. */
  disclosure_text: z.string().min(1).max(600),
  safety_policy: z.object({
    refuses: z.array(z.string()).default([]),
    escalates_to_human: z.array(z.string()).default([]),
  }),
});
export type PersonaPack = z.infer<typeof PersonaPack>;

/** Scope objects, per the v1.0.1 payload shape (objects, not bare arrays). */
export const MemoryScope = z.object({
  policy: MemoryPolicy,
  namespaces: z.array(z.string()).default([]),
});
export type MemoryScope = z.infer<typeof MemoryScope>;

export const ToolScope = z.object({
  allowed: z.array(Id).default([]),
  confirm_required: z.array(Id).default([]),
});
export type ToolScope = z.infer<typeof ToolScope>;

export const ChannelPresence = z.object({
  channels: z.array(z.string()).default([]),
});
export type ChannelPresence = z.infer<typeof ChannelPresence>;

/**
 * Capability flags captured at bind time.
 *
 * Snapshotting these is what lets replay run with the provider registry
 * unavailable — v1.0.1 lists "current provider registry state" as a forbidden
 * replay dependency.
 */
export const CapabilityFlags = z.object({
  streaming: z.boolean(),
  tools: z.boolean(),
  vision: z.boolean(),
  audio: z.boolean(),
  context_tokens: z.number().int().positive().nullable().default(null),
});
export type CapabilityFlags = z.infer<typeof CapabilityFlags>;

export const ParticipantKind = z.enum([
  'MODEL',
  'HUMAN',
  'PHONE_CALLER',
  'REMOTE_AGENT',
]);
export type ParticipantKind = z.infer<typeof ParticipantKind>;

/**
 * Sentinel provider id for seats that are people rather than models.
 *
 * v1.0.1 types `provider_id` and `model_id` as required strings, so a human
 * seat needs an explicit, honest value rather than a blank or a fake vendor
 * name. Gateway code treats this sentinel as "never call a provider".
 */
export const HUMAN_PROVIDER_ID = 'human';

/**
 * The immutable seat snapshot embedded in SEAT_ASSIGNED.
 *
 * Field-for-field this is v1.0.1's `required_payload.seat`, plus
 * `participant_kind` so replay can tell a human seat from a model seat without
 * consulting anything external.
 *
 * Nothing here is ever edited. Rebinding, scope changes, deactivation and
 * replacement all emit new events.
 */
export const SeatSnapshot = z.object({
  seat_id: Id,
  episode_id: Id,
  persona_id: Id,
  persona_version: SemVer,
  participant_id: Id.nullable().default(null),
  provider_id: z.string().min(1),
  model_id: z.string().min(1),
  model_version: z.string().nullable().default(null),
  provider_account_ref: z.string().nullable().default(null),
  memory_scope: MemoryScope,
  tool_scope: ToolScope,
  channel_presence: ChannelPresence,
  voice_profile_ref: z.string().nullable().default(null),
  visual_identity_ref: z.string().nullable().default(null),
  capabilities: CapabilityFlags,
  policy_version: z.string().min(1),
  created_at: Iso8601,
  participant_kind: ParticipantKind,
  /**
   * Persona identity snapshotted at assignment time, so replay can render the
   * roster when the persona registry is unavailable or has since changed.
   */
  display_name: z.string().min(1).max(120),
  disclosure_text: z.string().min(1).max(600),
});
export type SeatSnapshot = z.infer<typeof SeatSnapshot>;

export const SeatStatus = z.enum(['SEATED', 'READY', 'BLOCKED', 'WITHDRAWN', 'REPLACED']);
export type SeatStatus = z.infer<typeof SeatStatus>;

/** One entry per binding the seat has ever had, oldest first. */
export const BindingHistoryEntry = z.object({
  provider_id: z.string(),
  model_id: z.string(),
  model_version: z.string().nullable(),
  provider_account_ref: z.string().nullable(),
  capabilities: CapabilityFlags,
  bound_at: Iso8601,
  /** Absent on the original assignment; set on every rebind. */
  reason: z.string().optional(),
});
export type BindingHistoryEntry = z.infer<typeof BindingHistoryEntry>;

/**
 * Current seat state, derived by folding events over the snapshot.
 *
 * This is what the UI and the engine read. It is never the source of truth —
 * `materialize()` rebuilds it from the log on every load.
 */
export const DerivedSeat = z.object({
  /** The original immutable record, unchanged for the seat's whole life. */
  snapshot: SeatSnapshot,
  status: SeatStatus,
  blocked_reason: z.string().nullable().default(null),
  /** Effective binding after any rebinds. Equals the snapshot until rebound. */
  provider_id: z.string(),
  model_id: z.string(),
  model_version: z.string().nullable(),
  provider_account_ref: z.string().nullable(),
  capabilities: CapabilityFlags,
  memory_scope: MemoryScope,
  tool_scope: ToolScope,
  channel_presence: ChannelPresence,
  binding_history: z.array(BindingHistoryEntry),
  /** Set by SEAT_REPLACED; points at the seat that took over. */
  replaced_by_seat_id: Id.nullable().default(null),
  active: z.boolean(),
});
export type DerivedSeat = z.infer<typeof DerivedSeat>;

/** Build the initial derived seat from its immutable snapshot. */
export function deriveSeatFromSnapshot(snapshot: SeatSnapshot): DerivedSeat {
  return {
    snapshot,
    status: 'SEATED',
    blocked_reason: null,
    provider_id: snapshot.provider_id,
    model_id: snapshot.model_id,
    model_version: snapshot.model_version,
    provider_account_ref: snapshot.provider_account_ref,
    capabilities: snapshot.capabilities,
    memory_scope: snapshot.memory_scope,
    tool_scope: snapshot.tool_scope,
    channel_presence: snapshot.channel_presence,
    binding_history: [
      {
        provider_id: snapshot.provider_id,
        model_id: snapshot.model_id,
        model_version: snapshot.model_version,
        provider_account_ref: snapshot.provider_account_ref,
        capabilities: snapshot.capabilities,
        bound_at: snapshot.created_at,
      },
    ],
    replaced_by_seat_id: null,
    active: true,
  };
}

export function isHumanSeat(seat: DerivedSeat): boolean {
  return seat.snapshot.participant_kind !== 'MODEL';
}
