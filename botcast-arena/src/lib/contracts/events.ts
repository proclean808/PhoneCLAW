import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';

/**
 * M06_EVIDENCE_LEDGER — the append-only event taxonomy.
 *
 * Acceptance gate: "Corrections are superseding events, never destructive
 * edits to history." Nothing in this file offers an update or delete shape.
 * A correction is a new event carrying `supersedes`.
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
  'FAILURE_SURFACED',
  'CORRECTION_ISSUED',
]);
export type EventType = z.infer<typeof EventType>;

export const EpisodeEvent = z.object({
  event_id: Id,
  episode_id: Id,
  /** Gapless per episode. Replay consumes these in order. */
  sequence: Sequence,
  type: EventType,
  occurred_at: Iso8601,
  actor: Actor,
  /** The command that produced this event, for idempotency tracing. */
  command_id: Id.optional(),
  /** Set only on CORRECTION_ISSUED — points at the sequence being corrected. */
  supersedes: Sequence.optional(),
  payload: z.record(z.unknown()).default({}),
});
export type EpisodeEvent = z.infer<typeof EpisodeEvent>;

/**
 * Commands are the only way to mutate an episode. `command_id` makes every
 * one of them idempotent: replaying a command returns the original result
 * rather than producing a second state transition.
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
  'OPEN_ROUND',
  'ADVANCE_PHASE',
  'CLOSE_ROUND',
  'REQUEST_FLOOR',
  'GRANT_FLOOR',
  'YIELD_FLOOR',
  'REVOKE_FLOOR',
  'PUBLISH_TURN',
  'SUBMIT_SEALED_ANSWER',
  'REVEAL_SEALED_ANSWERS',
  'RECORD_CLAIM',
  'LINK_EVIDENCE',
  'RAISE_CHALLENGE',
  'CAST_VOTE',
  'RECORD_MINORITY_REPORT',
  'ENGAGE_KILL_SWITCH',
  'RELEASE_KILL_SWITCH',
  'ISSUE_CORRECTION',
]);
export type CommandType = z.infer<typeof CommandType>;

export const Command = z.object({
  command_id: Id,
  type: CommandType,
  actor: Actor,
  payload: z.record(z.unknown()).default({}),
});
export type Command = z.infer<typeof Command>;
