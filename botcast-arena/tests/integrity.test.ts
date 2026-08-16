import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  BUILD_CONTRACT_PATH,
  BUILD_CONTRACT_SHA256,
  BUILD_CONTRACT_VERSION,
  MODULE_MATRIX,
} from '../src/lib/contracts';

/**
 * Build-integrity guards.
 *
 * These enforce the real-software-only directive mechanically, so a future
 * change cannot quietly reintroduce a spec-only name, an architecture-layering
 * violation, or an acceptance claim pointing at a test that does not exist.
 */

function grep(pattern: string, paths: string[]): string[] {
  try {
    const out = execFileSync(
      'grep',
      ['-rniE', pattern, ...paths, '--exclude-dir=node_modules'],
      { encoding: 'utf8' },
    );
    return out.split('\n').filter(Boolean);
  } catch {
    // grep exits 1 when there are no matches.
    return [];
  }
}

test('integrity: the vendored build contract matches its pinned sha256', () => {
  const raw = JSON.parse(readFileSync(BUILD_CONTRACT_PATH, 'utf8')) as {
    schema_version: string;
    artifact: { content_sha256: string };
  };

  assert.equal(raw.schema_version, BUILD_CONTRACT_VERSION, 'code tracks the vendored version');
  assert.equal(
    raw.artifact.content_sha256,
    BUILD_CONTRACT_SHA256,
    'code pins the vendored hash',
  );

  // Recompute the hash the way the contract generator does: serialise the whole
  // document with the hash field removed, sorted keys, compact separators.
  const copy = JSON.parse(JSON.stringify(raw)) as Record<string, unknown> & {
    artifact: Record<string, unknown>;
  };
  delete copy.artifact.content_sha256;
  const canonical = stableStringify(copy);
  const recomputed = createHash('sha256').update(canonical, 'utf8').digest('hex');
  assert.equal(recomputed, BUILD_CONTRACT_SHA256, 'contract content is unmodified');
});

/** Match Python's json.dumps(sort_keys=True, separators=(",", ":")). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

test('integrity: no acceptance result cites a test file that does not exist', () => {
  const missing: string[] = [];

  for (const module of MODULE_MATRIX) {
    for (const result of module.acceptance_results) {
      // Evidence strings reference test files as "tests/<name>.test.ts[: detail]".
      for (const match of result.evidence.matchAll(/tests\/[\w.-]+\.test\.ts/g)) {
        if (!existsSync(match[0])) {
          missing.push(`${module.module_id} → ${result.gate} cites missing ${match[0]}`);
        }
      }
    }
  }

  assert.deepEqual(missing, [], `acceptance evidence must point at real tests:\n${missing.join('\n')}`);
});

test('integrity: every PASS gate cites concrete evidence', () => {
  const weak: string[] = [];
  for (const module of MODULE_MATRIX) {
    for (const result of module.acceptance_results) {
      if (result.status !== 'PASS') continue;
      if (result.evidence.trim().length < 20) {
        weak.push(`${module.module_id} → ${result.gate}`);
      }
    }
  }
  assert.deepEqual(weak, [], 'a PASS must state what proves it');
});

test('integrity: a module claiming PASS has no FAIL or BLOCKED gate', () => {
  const inconsistent = MODULE_MATRIX.filter(
    (m) =>
      m.status === 'PASS' &&
      m.acceptance_results.some((r) => r.status !== 'PASS'),
  ).map((m) => m.module_id);
  assert.deepEqual(inconsistent, [], 'PASS modules must have all gates passing');
});

test('integrity: spec-only names are not implemented, imported, or instantiated', () => {
  // Names that denote architecture concepts, not software in this repo.
  const specOnly = [
    'phoneclaw',
    'shut ?ai',
    'ledger ?trace',
    'continuous qualified presence',
    'agent ?octagon',
    'floor ?manager',
  ];
  const hits = grep(specOnly.join('|'), ['src', 'scripts']);
  assert.deepEqual(hits, [], `spec-only names must not appear in shipped code:\n${hits.join('\n')}`);
});

test('integrity: no uninstalled substrate is imported', () => {
  // These are named in the build contract as preferred infrastructure but are
  // NOT dependencies of this repo. Importing one without installing and
  // verifying it would be invented infrastructure.
  const notInstalled = ['litellm', 'livekit', 'open-webui', 'librechat', 'anythingllm', 'abacusai'];
  const hits = grep(`(from|require\\()\\s*['\"].*(${notInstalled.join('|')})`, ['src']);
  assert.deepEqual(hits, [], `substrate imported but not installed:\n${hits.join('\n')}`);
});

test('integrity: contracts do not import from arena or app layers', () => {
  // M01's gate: downstream modules consume contracts, never the reverse.
  const hits = grep(`from ['\"](@/lib/arena|@/app|\\.\\./arena)`, ['src/lib/contracts']);
  assert.deepEqual(hits, [], `contracts must not depend on downstream modules:\n${hits.join('\n')}`);
});

test('integrity: removed modules do not reappear', () => {
  // The pre-rewrite in-memory store and ledger were deleted; a reintroduction
  // would silently restore volatile authoritative state.
  for (const deprecated of ['src/lib/arena/store.ts', 'src/lib/arena/ledger.ts']) {
    assert.equal(existsSync(deprecated), false, `${deprecated} was removed and must stay removed`);
  }
});
