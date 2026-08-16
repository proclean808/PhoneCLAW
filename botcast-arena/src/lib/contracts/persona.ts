import { z } from 'zod';
import { Id, SemVer } from './primitives';

/**
 * M05_PERSONA_SEAT_REGISTRY contracts.
 *
 * Acceptance gate: "A Persona can be rebound from one model provider to
 * another without changing its public identity." That is enforced structurally
 * here — PersonaPack carries no provider or model field at all. The binding
 * lives on Seat, which is episode-scoped and disposable.
 */

export const MemoryPolicy = z.enum([
  'NONE',
  'EPISODE_ONLY',
  'SERIES_SCOPED',
  'PERSISTENT',
]);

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
      voice_ref: z.string().max(240).optional(),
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

/** Binding of a replaceable model to a stable persona, for one episode. */
export const ProviderBinding = z.object({
  provider: z.string().min(1),
  /** Pinned. A binding without an exact identifier cannot enter judged play. */
  model_id: z.string().min(1),
  model_version: z.string().optional(),
  /** Set when the operator supplies their own key rather than a shared pool. */
  byok: z.boolean().default(false),
  /**
   * Fail-closed marker. When the pinned model is unreachable the seat becomes
   * BLOCKED; M04's gate forbids silently substituting another provider.
   */
  fallback_policy: z.enum(['FAIL_CLOSED', 'EXPLICIT_ALTERNATES']).default('FAIL_CLOSED'),
  explicit_alternates: z.array(z.string()).default([]),
});
export type ProviderBinding = z.infer<typeof ProviderBinding>;

export const SeatStatus = z.enum([
  'SEATED',
  'READY',
  'BLOCKED',
  'WITHDRAWN',
]);
export type SeatStatus = z.infer<typeof SeatStatus>;

export const Seat = z.object({
  seat_id: Id,
  episode_id: Id,
  persona_id: Id,
  persona_version: SemVer,
  /** Absent for human/phone seats — those are people, not model bindings. */
  provider_binding: ProviderBinding.optional(),
  participant_kind: z.enum(['MODEL', 'HUMAN', 'PHONE_CALLER', 'REMOTE_AGENT']),
  status: SeatStatus.default('SEATED'),
  /** Why a seat is BLOCKED. Never blank when status is BLOCKED. */
  blocked_reason: z.string().optional(),
  tool_scope: z.array(Id).default([]),
  memory_scope: MemoryPolicy.default('EPISODE_ONLY'),
  channel_presence: z.array(z.string()).default([]),
});
export type Seat = z.infer<typeof Seat>;
