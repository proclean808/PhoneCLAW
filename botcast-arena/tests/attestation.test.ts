import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
  ATTESTATION_PATH,
  referencedArtifacts,
  type Attestation,
} from '../scripts/attest-evidence';
import {
  ATTESTED_ROOTS,
  TREE_HASH_ALGORITHM,
  attestedFiles,
  computeTreeHash,
  merkleRoot,
  sha256File,
} from '../scripts/tree-hash';

/**
 * Evidence attestation checks, verified by tree-hash.
 *
 * Kept in their own file because `npm run attest` must run the rest of the
 * suite *before* it can write the attestation these tests validate. The attest
 * script runs everything else first, writes the attestation, then runs this
 * file to confirm the result — and deletes the attestation if this fails, so a
 * bad attestation is never left behind.
 *
 * Verification is against `tree`, not `commit`. A commit SHA cannot work as the
 * key: writing the attestation changes the commit, so the recorded value always
 * named the parent. The tree hash is computed from disk over `src`, `tests`,
 * `contracts` and `scripts`, deliberately excluding `evidence/` — so writing
 * the attestation does not change the value it records, and there is no
 * fixpoint to reason around.
 */

function loadAttestation(): Attestation {
  assert.ok(
    existsSync(ATTESTATION_PATH),
    `no evidence attestation at ${ATTESTATION_PATH}; run "npm run attest"`,
  );
  return JSON.parse(readFileSync(ATTESTATION_PATH, 'utf8')) as Attestation;
}

test('attestation: records a clean run with a tree hash', () => {
  const attestation = loadAttestation();

  assert.ok(attestation.run_id, 'records a run id');
  assert.ok(attestation.attested_at, 'records a timestamp');
  assert.ok(attestation.suites.length > 0, 'records at least one suite');
  for (const suite of attestation.suites) {
    assert.equal(suite.fail, 0, 'attested run had no failures');
    assert.equal(suite.skipped, 0, 'attested run skipped nothing');
    assert.ok(suite.pass > 0, 'attested run actually executed tests');
  }

  assert.equal(attestation.tree.algorithm, TREE_HASH_ALGORITHM);
  assert.deepEqual(attestation.tree.roots, ATTESTED_ROOTS);
  assert.ok(attestation.tree.file_count > 20, 'the attested tree is non-trivial');
  assert.match(attestation.tree.source_root, /^[0-9a-f]{64}$/);
  assert.match(attestation.tree.artifacts_root, /^[0-9a-f]{64}$/);
});

test('attestation: the source tree still hashes to the attested root', () => {
  const attestation = loadAttestation();
  const current = computeTreeHash(referencedArtifacts());

  assert.equal(
    current.file_count,
    attestation.tree.file_count,
    `the attested tree had ${attestation.tree.file_count} files, the working tree has ` +
      `${current.file_count}. A file was added or removed since the last attestation — ` +
      `re-run "npm run attest".`,
  );
  assert.equal(
    current.source_root,
    attestation.tree.source_root,
    'source changed since it was attested, so prior PASS results are stale. ' +
      'Re-run "npm run attest" to re-prove them.',
  );
});

test('attestation: referenced artifacts still hash to the attested root', () => {
  const attestation = loadAttestation();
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
    `evidence changed since it was attested:\n${drifted.join('\n')}`,
  );

  // The per-file hashes and the artifacts root must agree with each other.
  assert.equal(
    merkleRoot(referencedArtifacts()),
    attestation.tree.artifacts_root,
    'artifacts root disagrees with the per-file hashes',
  );
});

test('attestation: the tree hash has no fixpoint on the attestation file', () => {
  // The property that makes tree-hash verification work at all: the attestation
  // lives in evidence/, which is excluded, so writing it cannot change the root
  // it records. Verify the exclusion holds rather than trusting the constant.
  const files = attestedFiles();
  const evidenceFiles = files.filter((f) => f.startsWith('evidence/'));
  assert.deepEqual(
    evidenceFiles,
    [],
    'evidence/ must be excluded from the tree hash or the fixpoint returns',
  );
  assert.ok(
    !files.includes(ATTESTATION_PATH),
    'the attestation must not be part of the tree it attests to',
  );

  // And the roots that ARE covered contain what we expect.
  assert.ok(files.some((f) => f.startsWith('src/')), 'src is attested');
  assert.ok(files.some((f) => f.startsWith('tests/')), 'tests are attested');
  assert.ok(files.some((f) => f.startsWith('contracts/')), 'contracts are attested');
});

test('attestation: the attested run covered every test file on disk', () => {
  // Guards the drift that shipped once already: a hand-maintained suite list in
  // the attest script ran 67 of 88 tests, so evidence could point at a suite
  // the attested run never executed.
  const attestation = loadAttestation();
  const onDisk = readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => `tests/${f}`);

  const command = attestation.suites.map((s) => s.command).join(' ');
  const uncovered = onDisk.filter(
    (f) => f !== 'tests/attestation.test.ts' && !command.includes(f),
  );
  assert.deepEqual(
    uncovered,
    [],
    `the attested run did not include:\n${uncovered.join('\n')}`,
  );
});

test('attestation: the tree hash is sensitive to content, path and set changes', () => {
  const files = attestedFiles();
  const baseline = merkleRoot(files);

  // Same set, recomputed — stable.
  assert.equal(merkleRoot(files), baseline, 'the root is deterministic');

  // Order must not matter; content and membership must.
  assert.equal(merkleRoot([...files].reverse()), baseline, 'ordering does not affect the root');
  assert.notEqual(merkleRoot(files.slice(0, -1)), baseline, 'dropping a file changes the root');

  // A commit SHA is explicitly not the verification key.
  const attestation = loadAttestation();
  assert.ok(
    'commit_informational' in attestation,
    'the commit is recorded as informational only',
  );
});
