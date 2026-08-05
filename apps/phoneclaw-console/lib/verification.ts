import fs from "node:fs";
import path from "node:path";

export type Outcome = "PASS" | "FAIL" | "NOT_RUN";

export interface VerificationReport {
  milestone: string;
  commit_sha: string;
  generated_at: string;
  android: {
    debug_build: Outcome;
    release_build: Outcome;
    unit_tests: { passed: number; failed: number; skipped: number };
    instrumentation_tests: { passed: number; failed: number; skipped: number; device: string };
    lint: Outcome;
  };
  invariants: Record<string, Outcome>;
  vercel: { build: Outcome; preview_url: string | null; production_url: string | null };
  physical_s26_acceptance: Outcome;
}

// Statically scoped: `sync-artifacts.mjs` copies generated artifacts here
// before the build, so this never reads outside the project directory.
const DATA_DIR = path.join(process.cwd(), "data");

/**
 * Reads the machine-generated report. The console displays it; it may never
 * alter it.
 *
 * When the artifact is absent we return null and pages render NOT_VERIFIED. We
 * deliberately do not synthesise a zeroed placeholder, because a report of
 * "0 failed" looks like a clean run.
 */
export function readVerification(): VerificationReport | null {
  try {
    const p = path.join(DATA_DIR, "d0-verification.json");
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8")) as VerificationReport;
  } catch {
    return null;
  }
}

export function readSchemas(): { name: string; body: string }[] {
  try {
    const dir = path.join(DATA_DIR, "contracts");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".schema.json"))
      .sort()
      .map((f) => ({ name: f, body: fs.readFileSync(path.join(dir, f), "utf8") }));
  } catch {
    return [];
  }
}
