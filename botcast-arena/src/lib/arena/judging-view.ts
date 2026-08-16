import { ArenaError, type BlindedCandidate, type Episode } from '@/lib/contracts';

const MODULE_ID = 'M07_DEBATE_JUDGING';

/**
 * The panel view: what a judge is permitted to see while judging is open.
 *
 * Built by *construction*, not by redaction. Nothing here starts from a full
 * record and strips fields — the returned object is assembled from the two
 * values a judge may have, so there is no field for a future change to forget
 * to remove. That is the difference between a blind that holds and one that
 * holds until somebody adds a property.
 */
export interface BlindedPanelView {
  judging_id: string;
  round_id: string;
  status: 'OPEN' | 'CLOSED' | 'REVEALED';
  blinded: boolean;
  candidates: BlindedCandidate[];
  /** Which candidates this judge has already scored. */
  scored_by_judge: string[];
}

export function blindedPanelView(
  episode: Episode,
  judgingId: string,
  judgeId: string,
): BlindedPanelView {
  const judging = episode.judging.find((j) => j.judging_id === judgingId);
  if (!judging) {
    throw new ArenaError('NOT_FOUND', `unknown judging round ${judgingId}`, MODULE_ID);
  }
  if (judging.judge_ids.length > 0 && !judging.judge_ids.includes(judgeId)) {
    throw new ArenaError(
      'NOT_AUTHORIZED',
      `${judgeId} is not on the panel for ${judgingId}`,
      MODULE_ID,
    );
  }

  return {
    judging_id: judging.judging_id,
    round_id: judging.round_id,
    status: judging.status,
    blinded: judging.blinded,
    // Rebuilt field by field. Copying the stored objects would carry whatever
    // a future change adds to them.
    candidates: judging.candidates.map((candidate) => ({
      candidate_ref: candidate.candidate_ref,
      text: candidate.text,
    })),
    scored_by_judge: judging.ballots
      .filter((b) => b.judge_id === judgeId)
      .map((b) => b.candidate_ref),
  };
}

/**
 * Every value a blinded view must never contain, for a given episode.
 *
 * Used by the leak sweep: seat ids, persona ids, display names, provider and
 * model identifiers are all identity, and any of them appearing in a panel view
 * would unblind it.
 */
export function identityTermsOf(episode: Episode): string[] {
  const terms = new Set<string>();
  for (const seat of episode.seats) {
    terms.add(seat.snapshot.seat_id);
    terms.add(seat.snapshot.persona_id);
    terms.add(seat.snapshot.display_name);
    terms.add(seat.provider_id);
    terms.add(seat.model_id);
    if (seat.snapshot.model_version) terms.add(seat.snapshot.model_version);
  }
  // Sentinel-free values that would match anything are dropped.
  return [...terms].filter((t) => t && t.length >= 4);
}
