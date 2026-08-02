// Retrieval ranking is the highest-risk logic in the memory feature: it
// decides what the model sees, and getting it wrong is invisible — the
// assistant just quietly reasons without the fact that mattered.

import { describe, it, expect } from "vitest";
import { scoreSkills, selectRelevantSkills, renderMemoryBlock } from "./memory";
import type { Skill } from "./api/client";

function skill(over: Partial<Skill> = {}): Skill {
  return {
    id: over.slug ?? "id",
    slug: "a-skill",
    title: "A skill",
    description: "",
    body: "body",
    tags: [],
    source_agent: "platformula",
    provenance: "",
    revision: 1,
    checksum: "abc",
    status: "active",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    used_count: 0,
    ...over,
  };
}

describe("scoreSkills", () => {
  it("ranks a title match above a body-only mention", () => {
    const titled = skill({ slug: "deploy", title: "Deploy checklist" });
    const mentioned = skill({ slug: "misc", title: "Misc", body: "we deploy on Fridays" });
    const ranked = scoreSkills("deploy the app", [mentioned, titled]);
    expect(ranked[0].skill.slug).toBe("deploy");
  });

  it("weights description like a title, per the Agent Skills standard", () => {
    // `description` is the field agents match on to decide whether to load a
    // skill, so a description hit must not rank below a body hit.
    const described = skill({ slug: "desc", title: "Unrelated name",
                              description: "How to deploy the application" });
    const bodyOnly = skill({ slug: "body", title: "Other", body: "deploy deploy deploy" });
    const ranked = scoreSkills("deploy", [bodyOnly, described]);
    expect(ranked[0].skill.slug).toBe("desc");
  });

  it("ignores archived skills", () => {
    const archived = skill({ slug: "gone", title: "Deploy checklist", status: "archived" });
    expect(scoreSkills("deploy", [archived])).toHaveLength(0);
  });

  it("returns nothing for a transcript of only stopwords", () => {
    expect(scoreSkills("can you show me the", [skill()])).toHaveLength(0);
  });

  it("does not match on short noise tokens", () => {
    const s = skill({ title: "Go", body: "an at it" });
    expect(scoreSkills("at it", [s])).toHaveLength(0);
  });

  it("prefers a skill that has actually worked before", () => {
    const proven = skill({ slug: "proven", title: "Deploy checklist", used_count: 3 });
    const unproven = skill({ slug: "unproven", title: "Deploy checklist",
                             updated_at: "2026-06-01T00:00:00Z" });
    const ranked = scoreSkills("deploy", [unproven, proven]);
    expect(ranked[0].skill.slug).toBe("proven");
  });

  it("caps the usage bonus so one popular skill cannot bury a better match", () => {
    const popular = skill({ slug: "popular", title: "Notes", body: "deploy", used_count: 500 });
    const exact = skill({ slug: "exact", title: "Deploy checklist" });
    const ranked = scoreSkills("deploy checklist", [popular, exact]);
    expect(ranked[0].skill.slug).toBe("exact");
  });

  it("reports which terms matched, so the audit can explain the choice", () => {
    const s = skill({ title: "Deploy checklist" });
    expect(scoreSkills("deploy now", [s])[0].matched).toContain("deploy");
  });
});

describe("selectRelevantSkills", () => {
  const many = Array.from({ length: 10 }, (_, i) =>
    skill({ slug: `s${i}`, title: `Deploy step ${i}`, body: "short" }));

  it("respects the count limit", () => {
    const picked = selectRelevantSkills("deploy", many, { limit: 3, budget: 10_000 });
    expect(picked.skills).toHaveLength(3);
    expect(picked.truncated).toBe(true);
  });

  it("respects the character budget", () => {
    const big = [
      skill({ slug: "big", title: "Deploy", body: "x".repeat(900) }),
      skill({ slug: "small", title: "Deploy", body: "y".repeat(10) }),
    ];
    const picked = selectRelevantSkills("deploy", big, { limit: 5, budget: 500 });
    // The oversized skill is skipped but the search continues — a later,
    // smaller skill can still fit.
    expect(picked.skills.map((s) => s.slug)).toEqual(["small"]);
    expect(picked.truncated).toBe(true);
  });

  it("is not truncated when everything fits", () => {
    const picked = selectRelevantSkills("deploy", [skill({ title: "Deploy" })],
                                        { limit: 5, budget: 10_000 });
    expect(picked.truncated).toBe(false);
    expect(picked.skills).toHaveLength(1);
  });

  it("returns an empty selection rather than throwing on no match", () => {
    const picked = selectRelevantSkills("completely unrelated words", [skill()]);
    expect(picked.skills).toEqual([]);
    expect(picked.rationale).toEqual([]);
  });

  it("carries a rationale for every chosen skill", () => {
    const picked = selectRelevantSkills("deploy", [skill({ title: "Deploy checklist" })]);
    expect(picked.rationale).toHaveLength(picked.skills.length);
    expect(picked.rationale[0]).toMatchObject({ slug: "a-skill" });
  });
});

describe("renderMemoryBlock", () => {
  it("is empty for no skills, so no stray header reaches the prompt", () => {
    expect(renderMemoryBlock([])).toBe("");
  });

  it("includes the title, tags and body", () => {
    const out = renderMemoryBlock([skill({ title: "Deploy", tags: ["ops"], body: "run tests" })]);
    expect(out).toContain("Deploy");
    expect(out).toContain("ops");
    expect(out).toContain("run tests");
  });
});
