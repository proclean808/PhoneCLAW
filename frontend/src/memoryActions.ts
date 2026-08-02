// PlatFormula.ONE — executing memory capabilities.
//
// `memory.remember` and `memory.forget` are capabilities like any other —
// they go through planning, policy and audit — but they are *not* executed by
// the Termux gateway, because they write to the skills store rather than to a
// shell. This module is the executor for them.
//
// Without this path the memory never evolves on its own: every skill has to
// be authored by hand through the API, and telling the assistant something
// teaches it nothing.

import { api, Skill } from "@/src/api/client";

export interface MemoryOutcome {
  verdict: "success" | "failed";
  message: string;
  /** Stored on the audit record so the write is as traceable as a shell call. */
  detail: Record<string, unknown>;
}

export function isMemoryCapability(capabilityId: string): boolean {
  return capabilityId.startsWith("memory.");
}

// Verbs that separate a subject from what is being said about it. Cutting
// here is what turns "the staging box is flaky on Mondays" into the title
// "Staging box" — so a second fact about the same subject lands on the same
// skill instead of creating a near-duplicate.
const PREDICATE_VERBS =
  /\b(is|are|was|were|isn't|aren't|needs?|should|must|has|have|had|will|won't|can|can't|does|do|goes|lives?|means?|takes?|gets?|prefers?|wants?|likes?|hates?)\b/i;

const LEADING_ARTICLE = /^(the|a|an|my|our|his|her|their|its)\s+/i;

/**
 * Turns a remembered sentence into a short subject-like title.
 *
 * Titles are how skills get matched for merging, so this deliberately aims at
 * the *subject* rather than a truncation of the whole sentence: two facts
 * about the staging box should accumulate on one skill.
 */
export function titleFor(content: string): string {
  let cleaned = content.trim().replace(/\s+/g, " ");
  // Stop at a clause boundary first — anything after a comma is elaboration.
  cleaned = cleaned.split(/[,.;:]\s/)[0];

  const verb = cleaned.match(PREDICATE_VERBS);
  // Only treat it as a subject if something meaningful precedes the verb;
  // "is the server up" starts with the verb and has no subject to extract.
  if (verb && verb.index !== undefined && verb.index > 2) {
    cleaned = cleaned.slice(0, verb.index).trim();
  }

  cleaned = cleaned.replace(LEADING_ARTICLE, "");
  const words = cleaned.split(" ").slice(0, 6).join(" ");
  const title = (words || content).slice(0, 60).trim();
  return title.charAt(0).toUpperCase() + title.slice(1);
}

async function remember(args: Record<string, unknown>): Promise<MemoryOutcome> {
  const content = String(args.content ?? "").trim();
  if (!content) {
    return { verdict: "failed", message: "Nothing to remember — the content was empty.", detail: {} };
  }
  const title = String(args.title ?? "").trim() || titleFor(content);

  // Look for an existing skill on the same subject before creating a new one.
  // Appending is what makes this *evolving* memory rather than an ever-growing
  // pile of near-duplicate skills.
  const existing = await findByTitle(title);

  if (existing) {
    if (existing.body.includes(content)) {
      return {
        verdict: "success",
        message: `Already remembered under "${existing.title}".`,
        detail: { skill_id: existing.id, slug: existing.slug, action: "noop" },
      };
    }
    const updated = await api.updateSkill(existing.slug, {
      body: `${existing.body.trim()}\n- ${content}`.trim(),
      source_agent: "platformula",
      status: "active",   // remembering something re-activates an archived skill
    });
    return {
      verdict: "success",
      message: `Added that to "${updated.title}" (revision ${updated.revision}).`,
      detail: { skill_id: updated.id, slug: updated.slug, action: "appended",
                revision: updated.revision },
    };
  }

  const created = await api.createSkill({
    title,
    body: `- ${content}`,
    description: content.slice(0, 300),
    source_agent: "platformula",
    provenance: `remembered ${new Date().toISOString()}`,
  });
  return {
    verdict: "success",
    message: `Remembered as "${created.title}".`,
    detail: { skill_id: created.id, slug: created.slug, action: "created" },
  };
}

async function forget(args: Record<string, unknown>): Promise<MemoryOutcome> {
  const name = String(args.name ?? "").trim();
  if (!name) {
    return { verdict: "failed", message: "Nothing to forget — no name was given.", detail: {} };
  }
  const target = await findByTitle(name);
  if (!target) {
    return {
      verdict: "failed",
      message: `I have nothing remembered under "${name}".`,
      detail: { searched: name },
    };
  }
  // Archive rather than delete: memory that turned out to be wrong is still
  // part of how the assistant's understanding got here, and the owner may
  // well want it back.
  const archived = await api.updateSkill(target.slug, { status: "archived" });
  return {
    verdict: "success",
    message: `Archived "${archived.title}". It will stop informing plans, and its history is kept.`,
    detail: { skill_id: archived.id, slug: archived.slug, action: "archived" },
  };
}

/**
 * Find a skill the owner is referring to by name.
 *
 * Matching is loose on purpose — a person says "the deploy checklist", not
 * "deploy-checklist" — but it never guesses across unrelated skills: an exact
 * or containment match only, preferring the shortest (most specific) title.
 */
async function findByTitle(name: string): Promise<Skill | null> {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const all = await api.listSkills({ includeArchived: true });
  const exact = all.find(
    (s) => s.title.toLowerCase() === needle || s.slug === needle,
  );
  if (exact) return exact;
  const contains = all
    .filter((s) => s.title.toLowerCase().includes(needle) || needle.includes(s.title.toLowerCase()))
    .sort((a, b) => a.title.length - b.title.length);
  return contains[0] ?? null;
}

export async function executeMemoryStep(
  capabilityId: string,
  args: Record<string, unknown>,
): Promise<MemoryOutcome> {
  try {
    if (capabilityId === "memory.remember") return await remember(args);
    if (capabilityId === "memory.forget") return await forget(args);
    return {
      verdict: "failed",
      message: `Unknown memory capability: ${capabilityId}`,
      detail: { capability_id: capabilityId },
    };
  } catch (e: any) {
    // Surface the real reason; a memory write that failed must never report
    // success, for the same reason a shell command that failed must not.
    return {
      verdict: "failed",
      message: e?.message || String(e),
      detail: { capability_id: capabilityId, error: String(e) },
    };
  }
}

/**
 * Record that these skills contributed to a plan that worked.
 *
 * Best-effort: this is bookkeeping that improves future ranking, and a
 * failure here must never turn a successful command into a failed one.
 */
export async function markSkillsUsed(slugs: string[]): Promise<void> {
  await Promise.all(
    slugs.map((slug) =>
      api.markSkillUsed(slug).catch(() => undefined),
    ),
  );
}
