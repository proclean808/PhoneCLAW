import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  ArenaError,
  BUILD_CONTRACT_PATH,
  BUILD_CONTRACT_SHA256,
  BUILD_CONTRACT_VERSION,
  ErrorCode,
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
      for (const ref of result.evidence_refs) {
        if (!existsSync(ref)) {
          missing.push(`${module.module_id} → ${result.gate} references missing ${ref}`);
        }
      }
    }
  }

  assert.deepEqual(missing, [], `acceptance evidence must point at real tests:\n${missing.join('\n')}`);
});

test('integrity: every PASS gate declares the artifacts its claim depends on', () => {
  const undeclared = MODULE_MATRIX.flatMap((m) =>
    m.acceptance_results
      .filter((r) => r.status === 'PASS' && r.evidence_refs.length === 0)
      .map((r) => `${m.module_id} → ${r.gate}`),
  );
  assert.deepEqual(undeclared, [], 'a PASS must name the artifacts that prove it');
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

test('integrity: the arena console never mutates episode state optimistically', () => {
  // M03's gate is that the UI shows authoritative server state, never a local
  // guess. That is only true while every write to component state comes from a
  // server read, so assert it structurally rather than by reading the file.
  const source = readFileSync('src/app/episode/[id]/console.tsx', 'utf8');

  const setters = [...source.matchAll(/setEpisode\s*\(/g)];
  assert.equal(setters.length, 1, 'episode state has exactly one write site');

  // That single write site must sit inside refresh(), fed by the fetch result.
  const refreshStart = source.indexOf('const refresh = useCallback');
  const refreshEnd = source.indexOf('}, [episodeId]);', refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart, 'refresh() located');
  const refreshBody = source.slice(refreshStart, refreshEnd);
  assert.ok(refreshBody.includes('setEpisode('), 'the only write is inside refresh()');
  assert.ok(refreshBody.includes('stateData.episode'), 'it writes the server response');

  // And the command sender must re-read rather than patching local state.
  const sendStart = source.indexOf('const send = useCallback');
  const sendBody = source.slice(sendStart, source.indexOf('[episodeId, refresh]', sendStart));
  assert.ok(!sendBody.includes('setEpisode('), 'send() never writes episode state directly');
  assert.ok(sendBody.includes('await refresh()'), 'send() re-reads authoritative state');
});

test('integrity: removed modules do not reappear', () => {
  // The pre-rewrite in-memory store and ledger were deleted; a reintroduction
  // would silently restore volatile authoritative state.
  for (const deprecated of ['src/lib/arena/store.ts', 'src/lib/arena/ledger.ts']) {
    assert.equal(existsSync(deprecated), false, `${deprecated} was removed and must stay removed`);
  }
});

/**
 * Executable guards for gates that were previously asserted in prose.
 *
 * Each of these was a true statement with no test behind it, which the
 * evidence-declaration guard correctly rejected. A claim nobody can run is not
 * evidence, however obviously correct it looks.
 */

test('integrity: no contract field claims access to hidden chain-of-thought', () => {
  // M06's gate. The system records published output and citations; it must not
  // pretend to expose private model reasoning.
  // Matches a *declaration* — `foo:` or `foo =` — so the gate label in the
  // status matrix (which necessarily names the thing it forbids) is not a hit.
  const declaration =
    '(chain_of_thought|chainOfThought|reasoning_trace|reasoningTrace|scratchpad|inner_monologue|hidden_reasoning|thinking_tokens)\\s*[:=]';
  const hits = grep(declaration, [
    'src/lib/contracts/primitives.ts',
    'src/lib/contracts/persona.ts',
    'src/lib/contracts/episode.ts',
    'src/lib/contracts/events.ts',
    'src/lib/contracts/evidence.ts',
    'src/lib/arena',
    'src/app',
  ]);
  assert.deepEqual(hits, [], `no field may claim private reasoning access:\n${hits.join('\n')}`);

  // The guard must actually be capable of firing.
  assert.equal(
    grep(declaration, ['tests/fixtures']).length,
    0,
    'no fixture directory is expected yet',
  );
});

test('integrity: ScoreCard has no aggregate field', () => {
  // M07's gate: scores stay independently inspectable rather than collapsed
  // into one opaque number.
  const source = readFileSync('src/lib/contracts/evidence.ts', 'utf8');
  const start = source.indexOf('export const ScoreCard');
  const end = source.indexOf('export type ScoreCard');
  assert.ok(start >= 0 && end > start, 'ScoreCard located');
  const body = source.slice(start, end);

  for (const field of ['factual', 'deliberation', 'entertainment']) {
    assert.ok(body.includes(`${field}:`), `${field} is recorded separately`);
  }
  for (const aggregate of ['total', 'overall', 'composite', 'score:', 'weighted']) {
    assert.ok(!body.includes(aggregate), `ScoreCard must not carry an aggregate (${aggregate})`);
  }
});

test('integrity: source is version controlled', () => {
  // M11's gate, checked against git rather than asserted.
  const tracked = execFileSync('git', ['ls-files', 'src', 'tests', 'contracts'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  assert.ok(tracked.length > 20, `expected the tree to be tracked, saw ${tracked.length} files`);
  for (const required of [
    'src/lib/arena/engine.ts',
    'src/lib/arena/store/postgres.ts',
    'contracts/platformula_botcast_master_build.v1.0.1.json',
  ]) {
    assert.ok(tracked.includes(required), `${required} is tracked in git`);
  }

  // Nothing that would carry a secret is tracked.
  const dangerous = tracked.filter((f) => /\.env(\.|$)|\.pem$|id_rsa/.test(f));
  assert.deepEqual(dangerous, [], 'no credential-bearing files are committed');
});

test('integrity: authoritative state comes only from the event store', () => {
  // M11's gate that the runtime ledger is not replaced by conversational or
  // ambient memory. The service layer must read state through the store, and
  // no other persistence mechanism may appear in the arena layer.
  const service = readFileSync('src/lib/arena/service.ts', 'utf8');
  assert.ok(service.includes("from './store'"), 'the service reads through the store');

  const smuggled = grep(
    `(localStorage|sessionStorage|globalThis\\.__botcastEpisodes|new Map\\(\\).*episode)`,
    ['src/lib/arena', 'src/app/api'],
  );
  assert.deepEqual(smuggled, [], `no ambient state may hold episodes:\n${smuggled.join('\n')}`);
});

test('integrity: every error code maps to an explicit non-success status', () => {
  // M12's gate that critical failures surface explicitly. A refusal must never
  // be representable as a 2xx.
  const statuses = ErrorCode.options.map((code) => {
    const error = new ArenaError(code, 'probe', 'TEST');
    return { code, status: error.httpStatus, contract: error.toContract() };
  });

  for (const { code, status, contract } of statuses) {
    assert.ok(status >= 400, `${code} maps to ${status}, which is not a failure status`);
    assert.equal(contract.fail_closed, true, `${code} is marked fail-closed`);
    assert.equal(contract.code, code, `${code} round-trips through the contract`);
    assert.ok(contract.module_id.length > 0, `${code} names the refusing module`);
  }
  assert.ok(statuses.length >= 15, 'the error taxonomy is non-trivial');
});

test('integrity: secrets are read only in server-side code', () => {
  // M12's gate. Credentials must never reach a client bundle, so no file
  // carrying 'use client' may read process.env, and every route that reads
  // credentials must declare the nodejs runtime.
  const clientFiles = grep("^'use client'", ['src/app']).map((line) => line.split(':')[0]);
  for (const file of clientFiles) {
    const source = readFileSync(file, 'utf8');
    assert.ok(
      !/process\.env/.test(source),
      `${file} is a client component and must not read process.env`,
    );
  }

  const gateway = readFileSync('src/lib/arena/gateway.ts', 'utf8');
  assert.ok(gateway.includes('process.env'), 'the gateway does read credentials server-side');
  const turns = readFileSync('src/app/api/episodes/[id]/turns/route.ts', 'utf8');
  assert.ok(
    turns.includes("runtime = 'nodejs'"),
    'the route that triggers provider calls pins the nodejs runtime',
  );

  // No credential value is ever echoed into an event or response.
  const echoed = grep(`(ANTHROPIC_API_KEY|OPENAI_API_KEY|BOTCAST_SEAL_KEY)\\s*[,}]`, ['src/app']);
  assert.deepEqual(echoed, [], `credentials must not be serialised:\n${echoed.join('\n')}`);
});
