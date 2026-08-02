// Title derivation decides whether a second fact about a subject lands on the
// existing skill or forks a near-duplicate — which is the difference between
// memory that evolves and memory that just accumulates.

import { describe, it, expect } from "vitest";
import { titleFor, isMemoryCapability } from "./memoryActions";

describe("titleFor", () => {
  it("extracts the subject rather than truncating the sentence", () => {
    expect(titleFor("the staging box is flaky on Mondays")).toBe("Staging box");
  });

  it("gives two facts about one subject the same title, so they merge", () => {
    const a = titleFor("the staging box is flaky on Mondays");
    const b = titleFor("the staging box needs a manual restart after deploys");
    expect(a).toBe(b);
  });

  it("strips leading articles and possessives", () => {
    expect(titleFor("my laptop is the M3")).toBe("Laptop");
    expect(titleFor("an old server was decommissioned")).toBe("Old server");
  });

  it("stops at a clause boundary", () => {
    expect(titleFor("coffee, always oat milk")).toBe("Coffee");
  });

  it("falls back to leading words when there is no predicate verb", () => {
    expect(titleFor("always run the tests before pushing")).toBe("Always run the tests before pushing");
  });

  it("does not strip a sentence that opens with the verb", () => {
    // "is" at position 0 leaves no subject to extract; cutting there would
    // produce an empty title.
    expect(titleFor("is the server up")).not.toBe("");
  });

  it("capitalises and bounds the length", () => {
    const long = titleFor("x".repeat(200));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long[0]).toBe(long[0].toUpperCase());
  });

  it("never returns an empty title", () => {
    expect(titleFor("...")).not.toBe("");
  });
});

describe("isMemoryCapability", () => {
  it("routes memory capabilities away from the gateway", () => {
    expect(isMemoryCapability("memory.remember")).toBe(true);
    expect(isMemoryCapability("memory.forget")).toBe(true);
  });

  it("leaves shell capabilities on the gateway path", () => {
    expect(isMemoryCapability("fs.write")).toBe(false);
    expect(isMemoryCapability("proc.uptime")).toBe(false);
  });
});
