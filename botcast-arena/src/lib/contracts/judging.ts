import { z } from 'zod';
import { Actor, Id, Iso8601, Sequence } from './primitives';

/**
 * M07 blinded judging.
 *
 * The gate is "Formal judging can hide model identity and shuffle candidate
 * order." Hiding has to be structural rather than editorial: if the blinded
 * view were built by *removing* fields from a full record, then every future
 * reader would have to remember to remove them, and one that forgot would
 * silently unblind the panel. That is exactly how DEFECT-002 happened.
 *
 * So a blinded candidate is a distinct type that has never held an identity.
 * It carries an opaque label and the answer text, and nothing else. The map
 * from label back to seat is sealed with the same AES-256-GCM envelope used for
 * sealed answers, and opened only when judging is revealed.
 */

export const JudgingStatus = z.enum(['OPEN', 'CLOSED', 'REVEALED']);
export type JudgingStatus = z.infer<typeof JudgingStatus>;

/**
 * What a judge sees. There is deliberately no seat_id, persona_id, provider_id
 * or model_id on this type — not nullable, absent.
 */
export const BlindedCandidate = z.object({
  /** Positional label such as "Candidate A". Never derived from a seat id. */
  candidate_ref: z.string().regex(/^Candidate [A-Z]$/),
  text: z.string(),
});
export type BlindedCandidate = z.infer<typeof BlindedCandidate>;

/** Revealed only after judging closes. */
export const CandidateAssignment = z.object({
  candidate_ref: z.string(),
  seat_id: Id,
});
export type CandidateAssignment = z.infer<typeof CandidateAssignment>;

/**
 * One judge's scores for one candidate.
 *
 * Scored against `candidate_ref`, never a seat. A ballot that named a seat
 * would defeat the blind, so the engine refuses one.
 */
export const JudgeBallot = z.object({
  ballot_id: Id,
  round_id: Id,
  judge_id: Id,
  candidate_ref: z.string(),
  factual: z.number().min(0).max(10),
  deliberation: z.number().min(0).max(10),
  entertainment: z.number().min(0).max(10),
  rationale: z.string().max(4000).default(''),
  cast_at: Iso8601,
  cast_sequence: Sequence,
});
export type JudgeBallot = z.infer<typeof JudgeBallot>;

/** Sealed envelope, matching the sealed-answer shape. */
export const SealedAssignmentEnvelope = z.object({
  alg: z.string(),
  iv: z.string(),
  ct: z.string(),
  tag: z.string(),
});

export const JudgingRoundRecord = z.object({
  judging_id: Id,
  round_id: Id,
  /** False would mean an open panel; the gate is about the true case. */
  blinded: z.boolean(),
  status: JudgingStatus,
  judge_ids: z.array(Id),
  /** Shuffled. Order carries no information about seat order. */
  candidates: z.array(BlindedCandidate),
  /** Opaque until reveal. */
  sealed_assignment: SealedAssignmentEnvelope,
  assignment_commitment: z.string(),
  opened_at: Iso8601,
  opened_sequence: Sequence,
  opened_by: Actor,
  closed_at: Iso8601.nullable().default(null),
  revealed_at: Iso8601.nullable().default(null),
  /** Populated only by JUDGING_REVEALED. */
  assignments: z.array(CandidateAssignment).default([]),
  ballots: z.array(JudgeBallot).default([]),
});
export type JudgingRoundRecord = z.infer<typeof JudgingRoundRecord>;

/**
 * Aggregated per-seat scores, derivable only after reveal.
 *
 * Still no aggregate across the three axes — M07 requires they stay
 * independently inspectable, so this carries three means and no total.
 */
export const SeatScoreSummary = z.object({
  seat_id: Id,
  candidate_ref: z.string(),
  ballots: z.number().int().nonnegative(),
  factual_mean: z.number(),
  deliberation_mean: z.number(),
  entertainment_mean: z.number(),
});
export type SeatScoreSummary = z.infer<typeof SeatScoreSummary>;

/** Labels are positional and capped at 26 candidates. */
export function candidateLabel(index: number): string {
  if (index < 0 || index > 25) {
    throw new RangeError(`candidate index ${index} is out of range (max 26 candidates)`);
  }
  return `Candidate ${String.fromCharCode(65 + index)}`;
}

/**
 * Derive per-seat score summaries from a revealed judging round.
 *
 * Returns empty for a round that has not revealed: before reveal there is no
 * seat to attribute a score to, which is the point.
 */
export function summariseScores(record: JudgingRoundRecord): SeatScoreSummary[] {
  if (record.status !== 'REVEALED') return [];
  return record.assignments.map((assignment) => {
    const ballots = record.ballots.filter(
      (b) => b.candidate_ref === assignment.candidate_ref,
    );
    const mean = (pick: (b: JudgeBallot) => number): number =>
      ballots.length === 0
        ? 0
        : Number((ballots.reduce((sum, b) => sum + pick(b), 0) / ballots.length).toFixed(4));
    return {
      seat_id: assignment.seat_id,
      candidate_ref: assignment.candidate_ref,
      ballots: ballots.length,
      factual_mean: mean((b) => b.factual),
      deliberation_mean: mean((b) => b.deliberation),
      entertainment_mean: mean((b) => b.entertainment),
    };
  });
}
