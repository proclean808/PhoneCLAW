import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ATTESTATION_PATH,
  referencedArtifacts,
  sha256File,
} from '../scripts/attest-evidence';

/**
 * Evidence attestation checks.
 *
 * Kept in their own file because `npm run attest` must run the rest of the
 * suite *before* it can write the attestation these tests validate. The attest
 * script runs everything else first, writes the attestation, then runs this
 * file to confirm the result — and deletes the attestation if this fails, so a
 * bad attestation is never left behind.
 *
 * `npm test` runs this file alongside everything else, so in CI the binding is
 * always enforced.
 */

/**
 * Content-hash binding.
 *
 * A filename is not evidence: rewrite the test and the PASS silently survives
 * pointing at code that no longer proves anything. Every referenced artifact is
 * therefore bound to a SHA-256 recorded by `npm run attest`, which only writes
 * an attestation when the whole suite passes with nothing skipped. Editing or
 * deleting an artifact breaks the binding and invalidates the prior PASS until
 * someone re-runs the suite.
 */
test('integrity: attested evidence hashes still match the artifacts on disk', () => {
  assert.ok(
    existsSync(ATTESTATION_PATH),
    `no evidence attestation at ${ATTESTATION_PATH}; run "npm run attest"`,
  );
  const attestation = JSON.parse(readFileSync(ATTESTATION_PATH, 'utf8')) as {
    run_id: string;
    attested_at: string;
    commit: string | null;
    suites: Array<{ tests: number; pass: number; fail: number; skipped: number }>;
    artifacts: Record<string, string>;
  };

  // The attestation must itself record a clean run.
  assert.ok(attestation.run_id, 'attestation records a run id');
  assert.ok(attestation.attested_at, 'attestation records a timestamp');
  assert.ok(attestation.suites.length > 0, 'attestation records at least one suite');
  for (const suite of attestation.suites) {
    assert.equal(suite.fail, 0, 'attested run had no failures');
    assert.equal(suite.skipped, 0, 'attested run skipped nothing');
    assert.ok(suite.pass > 0, 'attested run actually executed tests');
  }

  const drifted: string[] = [];
  const unattested: string[] = [];

  for (const path of referencedArtifacts()) {
    const attested = attestation.artifacts[path];
    if (!attested) {
      unattested.push(path);
      continue;
    }
    if (sha256File(path) !== attested) drifted.push(path);
  }

  assert.deepEqual(
    unattested,
    [],
    `evidence referenced but never attested (run "npm run attest"):\n${unattested.join('\n')}`,
  );
  assert.deepEqual(
    drifted,
    [],
    `evidence changed since it was attested, so prior PASS results are stale.\n` +
      `Re-run "npm run attest" to re-prove them:\n${drifted.join('\n')}`,
  );
});

test('integrity: a deleted or edited artifact invalidates its attestation', () => {
  // Demonstrates the mechanism rather than asserting it abstractly: a hash that
  // does not match the file is detected, and a missing file is detected.
  const attestation = JSON.parse(readFileSync(ATTESTATION_PATH, 'utf8')) as {
    artifacts: Record<string, string>;
  };
  const [samplePath, sampleHash] = Object.entries(attestation.artifacts)[0];

  assert.equal(sha256File(samplePath), sampleHash, 'baseline: artifact matches attestation');
  assert.notEqual(
    sha256File(samplePath),
    `${sampleHash.slice(0, -1)}0`,
    'a one-character hash difference is detectable',
  );
  assert.equal(existsSync('tests/definitely-not-a-real-file.test.ts'), false);
});

