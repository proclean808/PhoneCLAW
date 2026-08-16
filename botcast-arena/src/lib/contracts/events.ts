import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';

/**
 * M06_EVIDENCE_LEDGER — the append-only event taxonomy (build contract v1.0.1).
 *
 * Two rules shape this file:
 *
 *  1. "Corrections are superseding events, never destructive edits to history."
 *     Nothing here offers an update or delete shape.
 *
 *  2. v1.0.1's immutability rule: a SEAT_ASSIGNED payload is immutable
 *     historical state, so rebinding/scope changes/deactivation/replacement
 *     each get their own event rather than editing the original.
 */

export const EventType = z.enum([
  'EPISODE_CREATED',
  'EPISODE_STARTED',
  'EPISODE_PAUSED',
  'EPISODE_RESUMED',
  'EPISODE_CONCLUDED',
  'EPISODE_ABORTED',
  'PARTICIPANT_JOINED',
  'PARTICIPANT_LEFT',
  'SEAT_ASSIGNED',
  'SEAT_READY',
  'SEAT_BLOCKED',
  'SEAT_WITHDRAWN',
  // v1.0.1 follow-on seat events. Each supersedes prior derived seat state
  // without touching the original SEAT_ASSIGNED payload.
  'SEAT_REBOUND',
  'SEAT_SCOPE_CHANGED',
  'SEAT_DEACTIVATED',
  'SEAT_REPLACED',
  'ROUND_OPENED',
  'ROUND_PHASE_ADVANCED',
  'ROUND_CLOSED',
  'FLOOR_REQUESTED',
  'FLOOR_GRANTED',
  'FLOOR_YIELDED',
  'FLOOR_REVOKED',
  'TURN_PUBLISHED',
  'SEALED_ANSWER_SUBMITTED',
  'SEALED_ANSWERS_REVEALED',
  'CLAIM_RECORDED',
  'EVIDENCE_LINKED',
  'CHALLENGE_RAISED',
  'VOTE_CAST',
  'SCORE_RECORDED',
  'MINORITY_REPORT_RECORDED',
  'KILL_SWITCH_ENGAGED',
  'KILL_SWITCH_RELEASED',
  'MODEL_CALL_FAILED',
  // M10 tool layer. Every transition is auditable, including refusals.
  'TOOL_REGISTERED',
  'TOOL_INVOCATION_REQUESTED',
  'TOOL_INVOCATION_DENIED',
  'TOOL_INVOCATION_CONFIRMED',
  'TOOL_RESULT_RECORDED',
  // M10 A2A. Intake yields an observer; elevation is separate and authorized.
  'A2A_AGENT_INTAKE',
  'A2A_AGENT_ELEVATED',
  'A2A_AGENT_DEMOTED',
  // M08/M09 Arena-side ingress. An adapter asserts; the Arena decides.
  'CHANNEL_PARTICIPANT_INGRESSED',
  'CHANNEL_PARTICIPANT_RECONNECTED',
  'CHANNEL_DISCONNECTED',
  'CHANNEL_SIGNAL_IMPORTED',
  'RECORDING_DISCLOSURE_RECORDED',
  'PARTICIPANT_HANDOFF_STARTED',
  'PARTICIPANT_HANDOFF_ACCEPTED',
  // M07 blinded judging. The assignment map is sealed at open and only
  // opened at reveal, so no reader before reveal can unblind the panel.
  'JUDGING_OPENED',
  'BALLOT_CAST',
  'JUDGING_CLOSED',
  'JUDGING_REVEALED',
  'FAILURE_SURFACED',
  // Correction authority chain. CORRECTION_PROPOSED changes no derived state.
  'CORRECTION_PROPOSED',
  'CORRECTION_APPROVED',
  'CORRECTION_REJECTED',
]);
export type EventType = z.infer<typeof EventType>;

export const EpisodeEvent = z.object({
  event_id: Id,
  episode_id: Id,
  /** Gapless per episode, starting at 1. Replay consumes these in order. */
  sequence: Sequence,
  type: EventType,
  occurred_at: Iso8601,
  actor: Actor,
  /** The command that produced this event, for idempotency tracing. */
  command_id: Id.nullable().default(null),
  /**
   * Set only on CORRECTION_APPROVED — the sequence whose derived contribution
   * is superseded. A proposal deliberately does not carry this.
   */
  supersedes: Sequence.nullable().default(null),
  payload: z.record(z.unknown()).default({}),
});
export type EpisodeEvent = z.infer<typeof EpisodeEvent>;

/** An event the engine intends to append; the store assigns the sequence. */
export interface PendingEvent {
  type: EventType;
  actor: Actor;
  payload: Record<string, unknown>;
  command_id?: string | null;
  supersedes?: number | null;
}

/**
 * Commands are the only way to mutate an episode. `command_id` makes every one
 * of them idempotent: replaying a command returns the original events rather
 * than producing a second state transition.
 */
export const CommandType = z.enum([
  'START_EPISODE',
  'PAUSE_EPISODE',
  'RESUME_EPISODE',
  'CONCLUDE_EPISODE',
  'ABORT_EPISODE',
  'JOIN_PARTICIPANT',
  'LEAVE_PARTICIPANT',
  'ASSIGN_SEAT',
  'MARK_SEAT_READY',
  'BLOCK_SEAT',
  'REBIND_SEAT',
  'CHANGE_SEAT_SCOPE',
  'DEACTIVATE_SEAT',
  'REPLACE_SEAT',
  'OPEN_ROUND',
  'ADVANCE_PHASE',
  'CLOSE_ROUND',
  'REQUEST_FLOOR',
  'GRANT_FLOOR',
  'YIELD_FLOOR',
  'REVOKE_FLOOR',
  'PUBLISH_TURN',
  'GENERATE_TURN',
  'SUBMIT_SEALED_ANSWER',
  'REVEAL_SEALED_ANSWERS',
  'RECORD_CLAIM',
  'LINK_EVIDENCE',
  'RAISE_CHALLENGE',
  'CAST_VOTE',
  'RECORD_MINORITY_REPORT',
  'ENGAGE_KILL_SWITCH',
  'RELEASE_KILL_SWITCH',
  'OPEN_JUDGING',
  'CAST_BALLOT',
  'CLOSE_JUDGING',
  'REVEAL_JUDGING',
  'INGRESS_CHANNEL_PARTICIPANT',
  'DISCONNECT_CHANNEL_PARTICIPANT',
  'IMPORT_CHANNEL_SIGNAL',
  'RECORD_DISCLOSURE',
  'START_PARTICIPANT_HANDOFF',
  'ACCEPT_PARTICIPANT_HANDOFF',
  'REGISTER_TOOL',
  'REQUEST_TOOL_INVOCATION',
  'CONFIRM_TOOL_INVOCATION',
  'RECORD_TOOL_RESULT',
  'INTAKE_A2A_AGENT',
  'ELEVATE_A2A_AGENT',
  'DEMOTE_A2A_AGENT',
  'PROPOSE_CORRECTION',
  'APPROVE_CORRECTION',
  'REJECT_CORRECTION',
]);
export type CommandType = z.infer<typeof CommandType>;

export const Command = z.object({
  command_id: Id,
  type: CommandType,
  actor: Actor,
  payload: z.record(z.unknown()).default({}),
});
export type Command = z.infer<typeof Command>;

/** Commands whose effect is asynchronous I/O rather than a pure transition. */
export const ASYNC_COMMANDS: CommandType[] = ['GENERATE_TURN'];
