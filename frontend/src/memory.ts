// PlatFormula.ONE — selecting which memory to put in front of the model.
//
// Skills memory is only a source of truth if the assistant actually reasons
// from it. But an on-device model has a small context (a 1-3B GGUF is
// typically 2-4k tokens), so "send everything" would either overflow the
// window or crowd out the capability catalogue the planner needs to emit a
// valid plan.
//
// So the selection is deliberately cheap and explainable: score each skill
// against the transcript by term overlap, take the best few, and stop at a
// character budget. No embeddings, no network call, nothing that can fail or
// stall the phone mid-command — and the reason a skill was included is
// something a human can reconstruct.

import type { Skill } from "@/src/api/client";

/** Roughly 4 chars/token; keeps the memory block well inside a small window. */
export const DEFAULT_MEMORY_BUDGET = 1200;
export const DEFAULT_MEMORY_LIMIT = 4;

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "at", "for",
  "with", "is", "are", "was", "were", "be", "been", "do", "does", "did", "my",
  "me", "i", "you", "it", "this", "that", "please", "can", "could", "would",
  "show", "get", "give", "tell", "what", "how", "when", "where", "run",
]);

function terms(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

export interface ScoredSkill {
  skill: Skill;
  score: number;
  matched: string[];
}

/**
 * Rank skills against a transcript.
 *
 * Title and tag hits count for more than body hits: a skill called "Deploy
 * checklist" is a better answer to "deploy the app" than one that merely
 * mentions deploying somewhere in its body.
 */
export function scoreSkills(transcript: string, skills: Skill[]): ScoredSkill[] {
  const wanted = new Set(terms(transcript));
  if (wanted.size === 0) return [];

  const scored: ScoredSkill[] = [];
  for (const skill of skills) {
    if (skill.status !== "active") continue;
    const titleTerms = new Set(terms(skill.title));
    // `description` is the field the Agent Skills standard designates for
    // exactly this decision — whether a skill is worth loading at all — so it
    // is weighted alongside the title rather than treated as prose.
    const descTerms = new Set(terms(skill.description));
    const tagTerms = new Set(skill.tags.flatMap(terms));
    const bodyTerms = new Set(terms(skill.body));

    let score = 0;
    const matched: string[] = [];
    for (const term of wanted) {
      if (titleTerms.has(term) || descTerms.has(term)) { score += 3; matched.push(term); }
      else if (tagTerms.has(term)) { score += 2; matched.push(term); }
      else if (bodyTerms.has(term)) { score += 1; matched.push(term); }
    }
    if (score === 0) continue;

    // A skill that has actually worked before beats an equally-matching one
    // that has never been used, but the bonus is capped so a single popular
    // skill cannot crowd out a better match forever.
    const proven = Math.min(skill.used_count ?? 0, 3) * 0.5;
    scored.push({ skill, score: score + proven, matched });
  }

  return scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Stable tie-break, newest first — later understanding usually wins.
    return b.skill.updated_at.localeCompare(a.skill.updated_at);
  });
}

export interface SelectedMemory {
  skills: Skill[];
  /** Why these were chosen — recorded in the audit trail alongside the plan. */
  rationale: { slug: string; score: number; matched: string[] }[];
  truncated: boolean;
}

export function selectRelevantSkills(
  transcript: string,
  skills: Skill[],
  { limit = DEFAULT_MEMORY_LIMIT, budget = DEFAULT_MEMORY_BUDGET } = {},
): SelectedMemory {
  const ranked = scoreSkills(transcript, skills);
  const chosen: Skill[] = [];
  const rationale: SelectedMemory["rationale"] = [];
  let used = 0;
  let truncated = false;

  for (const entry of ranked) {
    if (chosen.length >= limit) { truncated = true; break; }
    const cost = costOf(entry.skill);
    if (used + cost > budget) {
      // Skip this one but keep looking: a later, smaller skill may still fit.
      truncated = true;
      continue;
    }
    chosen.push(entry.skill);
    rationale.push({ slug: entry.skill.slug, score: entry.score, matched: entry.matched });
    used += cost;
  }

  return { skills: chosen, rationale, truncated };
}

/** Renders the selected skills into the block handed to the model. */
export function renderMemoryBlock(skills: Skill[]): string {
  if (skills.length === 0) return "";
  const parts = skills.map(
    (s) => `### ${s.title}${s.tags.length ? ` [${s.tags.join(", ")}]` : ""}\n${s.body.trim()}`,
  );
  return parts.join("\n\n");
}

/** Budget cost of a skill, matching what `renderMemoryBlock` emits. */
function costOf(skill: Skill): number {
  return skill.title.length + skill.body.length;
}
