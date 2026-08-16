#!/usr/bin/env tsx
/**
 * Evidence attestation.
 *
 * A PASS that points at a filename is only as good as the file's contents at
 * the moment someone last looked. Rewrite the test, and the PASS silently
 * survives pointing at code that no longer proves anything.
 *
 * This script closes that gap: it runs the suites, and *only if they all pass*
 * writes an attestation binding each evidence artifact to its SHA-256, plus the
 * commit, run id, and timestamp. `tests/integrity.test.ts` then fails the build
 * whenever a referenced artifact is missing, or its current hash differs from
 * the attested one — so a changed or deleted test invalidates the prior PASS
 * automatically and can only be restored by re-running this.
 *
 * Usage:  npm run attest
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { MODULE_MATRIX } from '../src/lib/contracts/modules';
import { computeTreeHash, sha256File, type TreeHash } from './tree-hash';

export { sha256File } from './tree-hash';

export const ATTESTATION_PATH = 'evidence/attestation.json';

export interface Attestation {
  run_id: string;
  attested_at: string;
  /**
   * What the attestation is verified against. Content-addressed, computed from
   * disk, and excluding `evidence/` — so writing this file does not change the
   * value it records.
   */
  tree: TreeHash;
  /**
   * Informational only, and explicitly NOT the verification key. An attestation
   * cannot name the commit that contains it, so this always names the parent.
   * Verification uses `tree` instead.
   */
  commit_informational: string | null;
  node_version: string;
  suites: Array<{ command: string; tests: number; pass: number; fail: number; skipped: number }>;
  artifacts: Record<string, string>;
}

/** Every artifact any acceptance result depends on. */
export function referencedArtifacts(): string[] {
  const refs = new Set<string>();
  for (const module of MODULE_MATRIX) {
    for (const result of module.acceptance_results) {
      for (const ref of result.evidence_refs) refs.add(ref);
    }
  }
  return [...refs].sort();
}

function currentCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function runSuite(command: string, args: string[], env: Record<string, string>) {
  const output = execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  const num = (key: string) => {
    const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
    return match ? Number(match[1]) : 0;
  };
  return {
    command: [command, ...args].join(' '),
    tests: num('tests'),
    pass: num('pass'),
    fail: num('fail'),
    skipped: num('skipped'),
  };
}

function main(): void {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      'refusing to attest: TEST_DATABASE_URL is unset, so the durability and database ' +
        'leak sweeps would skip. An unrun suite cannot attest anything.',
    );
    process.exit(1);
  }

  // Derived from disk, not hand-listed. A hand-listed set silently drifts:
  // adding tests/tools.test.ts to `npm test` but not here would have attested
  // evidence pointing at a suite this run never executed.
  //
  // Phase 1 excludes tests/attestation.test.ts alone, because it validates the
  // attestation this run is about to produce and so cannot pass beforehand.
  const suiteFiles = readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts') && f !== 'attestation.test.ts')
    .sort()
    .map((f) => `tests/${f}`);

  if (suiteFiles.length === 0) {
    console.error('refusing to attest: no test files found');
    process.exit(1);
  }
  console.log(`suites: ${suiteFiles.join(' ')}`);

  console.log('phase 1: running suites…');
  const suite = runSuite('npx', ['tsx', '--test', ...suiteFiles], {
    BOTCAST_DEV_STORE: 'file',
    TEST_DATABASE_URL: databaseUrl,
  });

  if (suite.fail > 0 || suite.tests === 0) {
    console.error(`refusing to attest: ${suite.fail} failing of ${suite.tests}`);
    process.exit(1);
  }
  if (suite.skipped > 0) {
    console.error(
      `refusing to attest: ${suite.skipped} skipped. A skipped test is not evidence.`,
    );
    process.exit(1);
  }

  const missing = referencedArtifacts().filter((path) => !existsSync(path));
  if (missing.length > 0) {
    console.error(`refusing to attest: missing artifacts:\n  ${missing.join('\n  ')}`);
    process.exit(1);
  }

  const artifacts: Record<string, string> = {};
  for (const path of referencedArtifacts()) artifacts[path] = sha256File(path);

  const attestation: Attestation = {
    run_id: randomUUID(),
    attested_at: new Date().toISOString(),
    tree: computeTreeHash(referencedArtifacts()),
    commit_informational: currentCommit(),
    node_version: process.version,
    suites: [suite],
    artifacts,
  };

  mkdirSync('evidence', { recursive: true });
  writeFileSync(ATTESTATION_PATH, `${JSON.stringify(attestation, null, 2)}\n`, 'utf8');

  // Phase 2: prove the attestation we just wrote actually validates. If it does
  // not, remove it rather than leaving a broken attestation on disk.
  console.log('phase 2: verifying the attestation…');
  try {
    const check = runSuite('npx', ['tsx', '--test', 'tests/attestation.test.ts'], {
      BOTCAST_DEV_STORE: 'file',
      TEST_DATABASE_URL: databaseUrl,
    });
    if (check.fail > 0 || check.pass === 0) {
      throw new Error(`attestation self-check failed (${check.fail} failing)`);
    }
  } catch (error) {
    rmSync(ATTESTATION_PATH, { force: true });
    console.error(
      `attestation removed: it did not validate. ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exit(1);
  }

  console.log(
    `attested ${Object.keys(artifacts).length} artifacts from ${suite.pass} passing tests`,
  );
  console.log(
    `run_id ${attestation.run_id} · tree ${attestation.tree.source_root.slice(0, 16)}… ` +
      `(${attestation.tree.file_count} files)`,
  );
  console.log(`commit (informational only): ${attestation.commit_informational ?? 'none'}`);
}

if (process.argv[1]?.endsWith('attest-evidence.ts')) main();
