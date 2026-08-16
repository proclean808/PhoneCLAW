import { z } from 'zod';
import { Id, Iso8601 } from './primitives';

/**
 * M06 / M07 contracts — claims, evidence, challenges, votes and scores.
 *
 * Gate: "No field claims access to hidden model chain-of-thought." Nothing
 * below records reasoning traces; only published output and its citations.
 */

export const Claim = z.object({
  claim_id: Id,
  episode_id: Id,
  round_id: Id,
  seat_id: Id,
  /** Verbatim from a published turn — extracted, never paraphrased silently. */
  text: z.string().min(1).max(2000),
  extracted_at: Iso8601,
  /** Sequence of the TURN_PUBLISHED event this claim came from. */
  source_sequence: z.number().int().positive(),
});
export type Claim = z.infer<typeof Claim>;

export const EvidenceStance = z.enum(['SUPPORTS', 'CONTRADICTS', 'UNRESOLVED']);
export type EvidenceStance = z.infer<typeof EvidenceStance>;

export const Evidence = z.object({
  evidence_id: Id,
  episode_id: Id,
  claim_id: Id,
  stance: EvidenceStance,
  source_uri: z.string().max(2048).optional(),
  source_title: z.string().max(400).optional(),
  excerpt: z.string().max(4000).optional(),
  /** Hash of the retrieved payload, so a later fetch can be compared. */
  content_hash: z.string().optional(),
  retrieved_at: Iso8601,
  retrieved_by_seat_id: Id,
});
export type Evidence = z.infer<typeof Evidence>;

export const Challenge = z.object({
  challenge_id: Id,
  episode_id: Id,
  claim_id: Id,
  raised_by_seat_id: Id,
  reason: z.string().min(1).max(2000),
  raised_at: Iso8601,
  resolution: z.enum(['UPHELD', 'REJECTED', 'OPEN']).default('OPEN'),
});
export type Challenge = z.infer<typeof Challenge>;

/**
 * Scores stay separable. M07's gate: "Scores remain independently inspectable
 * rather than collapsed into one opaque number" — so there is no `total`.
 */
export const ScoreCard = z.object({
  score_id: Id,
  episode_id: Id,
  round_id: Id,
  subject_seat_id: Id,
  judge_id: Id,
  /** True when the judge could not see which model produced the candidate. */
  blinded: z.boolean(),
  factual: z.number().min(0).max(10),
  deliberation: z.number().min(0).max(10),
  entertainment: z.number().min(0).max(10),
  rationale: z.string().max(4000).default(''),
  recorded_at: Iso8601,
});
export type ScoreCard = z.infer<typeof ScoreCard>;

export const Vote = z.object({
  vote_id: Id,
  episode_id: Id,
  round_id: Id,
  voter_participant_id: Id,
  choice_seat_id: Id,
  /**
   * External reactions import as attributed signals. M09's gate forbids
   * treating them as verified one-person-one-vote.
   */
  weight_class: z.enum(['VERIFIED_HUMAN', 'EXTERNAL_SIGNAL', 'PANEL_JUDGE']),
  channel: z.string().default('web'),
  cast_at: Iso8601,
});
export type Vote = z.infer<typeof Vote>;

/** Consensus is optional; the dissent survives synthesis. */
export const MinorityReport = z.object({
  report_id: Id,
  episode_id: Id,
  round_id: Id,
  seat_id: Id,
  position: z.string().min(1).max(8000),
  recorded_at: Iso8601,
});
export type MinorityReport = z.infer<typeof MinorityReport>;
