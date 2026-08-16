import { z } from 'zod';

/**
 * M01_CANONICAL_CONTRACTS — shared primitives.
 *
 * Contract rule from the build handoff: no provider-specific field may be
 * required by a canonical object. Provider detail lives in `provider_binding`
 * and telemetry records, never in Persona or Episode identity.
 */

export const Iso8601 = z.string().datetime({ offset: true });

export const Id = z.string().min(1).max(128);

export const SemVer = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, 'expected MAJOR.MINOR.PATCH');

/** Monotonic per-episode ledger position. Gapless, starts at 1. */
export const Sequence = z.number().int().positive();

export const ActorKind = z.enum([
  'HUMAN',
  'MODEL',
  'PHONE_CALLER',
  'REMOTE_AGENT',
  'MODERATOR',
  'SYSTEM',
]);
export type ActorKind = z.infer<typeof ActorKind>;

export const Actor = z.object({
  actor_id: Id,
  kind: ActorKind,
  display_name: z.string().min(1).max(120),
});
export type Actor = z.infer<typeof Actor>;

/**
 * Error taxonomy (M01 "Error/fail-closed contract").
 *
 * Every one of these is an explicit, surfaced failure. The architecture
 * principles forbid inferred success, so there is deliberately no
 * `DEGRADED_BUT_CONTINUING` member.
 */
export const ErrorCode = z.enum([
  'CONTRACT_VIOLATION',
  'IDEMPOTENCY_CONFLICT',
  'ILLEGAL_STATE_TRANSITION',
  /** No durable store is available. Never downgrade to a volatile one. */
  'PERSISTENCE_UNAVAILABLE',
  /** Optimistic-concurrency loss: another writer advanced the log first. */
  'CONCURRENT_MODIFICATION',
  /** Actor is not an authorized moderator for this episode. */
  'NOT_AUTHORIZED',
  'CORRECTION_NOT_PENDING',
  /** No sealing key configured; refuse rather than store an answer in clear. */
  'SEAL_UNAVAILABLE',
  /** A revealed answer does not match the commitment recorded when sealed. */
  'SEAL_COMMITMENT_MISMATCH',
  /** Tool needs explicit moderator confirmation before it may run. */
  'TOOL_CONFIRMATION_REQUIRED',
  /** A2A agent is still an observer and has not been elevated. */
  'OBSERVER_NOT_ELEVATED',
  /** A filesystem/shell/payment/broker tool was refused to a generic seat. */
  'DANGEROUS_CAPABILITY_REFUSED',
  'FLOOR_NOT_HELD',
  'FLOOR_ALREADY_HELD',
  'FLOOR_LEASE_EXPIRED',
  'SEAT_NOT_SEATED',
  'MODEL_BINDING_UNAVAILABLE',
  'PROVIDER_UNCONFIGURED',
  'SEALED_ROUND_VIOLATION',
  'BUDGET_EXCEEDED',
  'KILL_SWITCH_ENGAGED',
  'CAPABILITY_NOT_GRANTED',
  'NOT_FOUND',
  'MODULE_NOT_IMPLEMENTED',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const FailClosedError = z.object({
  code: ErrorCode,
  message: z.string(),
  /** Which module refused. Keeps blame attributable across substrates. */
  module_id: z.string(),
  /** True when the correct behavior was to stop rather than substitute. */
  fail_closed: z.boolean(),
  details: z.record(z.unknown()).optional(),
});
export type FailClosedError = z.infer<typeof FailClosedError>;

export class ArenaError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly moduleId: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ArenaError';
  }

  toContract(): FailClosedError {
    return {
      code: this.code,
      message: this.message,
      module_id: this.moduleId,
      fail_closed: true,
      details: this.details,
    };
  }

  /** HTTP status chosen so callers never mistake a refusal for a success. */
  get httpStatus(): number {
    switch (this.code) {
      case 'NOT_FOUND':
        return 404;
      case 'CONTRACT_VIOLATION':
        return 422;
      case 'IDEMPOTENCY_CONFLICT':
      case 'ILLEGAL_STATE_TRANSITION':
      case 'FLOOR_ALREADY_HELD':
      case 'FLOOR_NOT_HELD':
      case 'FLOOR_LEASE_EXPIRED':
      case 'SEAT_NOT_SEATED':
      case 'SEALED_ROUND_VIOLATION':
        return 409;
      case 'CAPABILITY_NOT_GRANTED':
      case 'KILL_SWITCH_ENGAGED':
      case 'OBSERVER_NOT_ELEVATED':
      case 'DANGEROUS_CAPABILITY_REFUSED':
        return 403;
      case 'TOOL_CONFIRMATION_REQUIRED':
        return 428;
      case 'BUDGET_EXCEEDED':
        return 429;
      case 'MODEL_BINDING_UNAVAILABLE':
      case 'PROVIDER_UNCONFIGURED':
      case 'MODULE_NOT_IMPLEMENTED':
      case 'SEAL_UNAVAILABLE':
        return 503;
      case 'SEAL_COMMITMENT_MISMATCH':
        return 409;
      default:
        return 500;
    }
  }
}
