// Copies the generated artifacts this console displays into a statically
// scoped directory inside the project.
//
// Two reasons, both real:
//  1. On Vercel the Root Directory is apps/phoneclaw-console, so `../../` is
//     not guaranteed to exist at build time — reading it would leave the site
//     permanently showing NOT_VERIFIED.
//  2. A dynamic parent-path read makes Next trace the entire repository into
//     the serverless output.
//
// This copies only generated, already-sanitized artifacts. It never reaches
// for secrets, device state or private audit payloads.
import { mkdirSync, existsSync, readdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const dataDir = join(here, "data");

mkdirSync(join(dataDir, "contracts"), { recursive: true });

const contracts = join(repo, "contracts");
let copied = 0;
if (existsSync(contracts)) {
  for (const f of readdirSync(contracts).filter((f) => f.endsWith(".schema.json"))) {
    copyFileSync(join(contracts, f), join(dataDir, "contracts", f));
    copied += 1;
  }
}

const report = join(repo, "artifacts", "verification", "d0-verification.json");
if (existsSync(report)) {
  copyFileSync(report, join(dataDir, "d0-verification.json"));
} else if (!existsSync(join(dataDir, "d0-verification.json"))) {
  // Absent is absent. We write nothing, so the page renders NOT_VERIFIED
  // rather than a zeroed report that would read like a clean run.
  writeFileSync(join(dataDir, ".no-report"), "no verification artifact at build time\n");
}

console.log(`sync-artifacts: ${copied} schema(s), report ${existsSync(report) ? "present" : "ABSENT"}`);
