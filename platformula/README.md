# Platformula — persistence + ingest MVP

Stdlib-only Python 3.9+ runtime. No third-party dependencies, no network calls.

## Workspace

Canonical root is `~/Platformula`, overridable with `PLATFORMULA_HOME` (every
tool also takes `-W/--workspace`). Created on demand; nothing under
`exports/incoming/` is ever written, moved or deleted.

```
~/Platformula/
  exports/incoming/     drop zone for AI exports (read-only to this runtime)
  exports/state/        ingest-manifest.jsonl (one record per ingested file)
  threads/<provider>/   normalized threads       platformula.thread/v1
  sources/              urls.jsonl, citations.jsonl, sources.jsonl
  artifacts/blobs|meta/ content-addressed artifacts + accumulating provenance
  piecepipe/            hash-chained pipes
  threadlocker/         canonical work threads   threadlocker.workthread/v1
  index/                9 machine-readable indexes + index.json manifest
  evidence/             discovery reports, status snapshots
  state/                last-ingest.json, last-harvest.json
```

## Commands (`platformula/bin` on PATH)

| command | what it does |
|---------|--------------|
| `pla-ingest-ai` | ingest `exports/incoming` (ZIP/JSON/JSONL/MD), normalize, then harvest |
| `pla-sources harvest\|stats\|list` | (re)build the three source files from `threads/` |
| `pla-piecepipe pack\|inspect\|verify\|unpack` | hash-chained piece store, fail-closed |
| `pla-threadlocker init\|attach-session\|attach-context\|set-state\|lock\|unlock\|show\|list\|verify\|verify-all` | canonical work threads |
| `pla-hermes discover` | Hermes CLI + MCP probe, writes `evidence/hermes-discovery.json` |
| `pla-obsidian discover\|probe` | vault discovery + controlled write/read/reread/hash probe |
| `pla-index build\|show <name>` | the 9 indexes |
| `pla-status [--json] [--save] [--no-probe]` | whole-system status |

Every command takes `--json`. Exit codes: `0` ok, `1` verification failed or a
probe came back blocked, `2` usage error.

## Guarantees

* **Provenance everywhere.** Each thread, message, artifact, file and source
  edge carries `{source_file, source_sha256, source_member, source_pointer,
  extracted_at, extractor, extractor_version, donor_id}`. Ingest re-verifies
  the input's sha256 after reading and records `original_verified_unchanged`.
* **Dedup on content, never on provenance.** One canonical URL becomes one
  record in `sources.jsonl` carrying every discovery edge that found it
  (different threads, different messages, different raw URL forms). Raw edges
  stay in `urls.jsonl` / `citations.jsonl`.
* **Stable identity.** Thread ids derive from `(provider, provider_thread_id)`,
  so the same conversation arriving loose and inside a ZIP merges into one
  thread file with two provenance edges.
* **Fail closed.** PiecePipe `verify` rejects missing pieces, size/hash
  mismatch, bad ordering, broken prev-hash, final-chain mismatch and stray
  piece files; `unpack` refuses to write anything when verification fails.
  ThreadLocker `verify` rejects schema violations, cross-layer id collisions,
  layer conflation, dangling thread refs and out-of-band state edits.
* **No fabricated capability.** Hermes, Obsidian, Ollama and the AI Exporter
  are reported only from probe evidence; absence is `BLOCKED_*`.

## Contracts

```
protocols/thread/thread.schema.json            platformula.thread/v1
protocols/sources/discovery-edge.schema.json   platformula.discovery-edge/v1
protocols/sources/source-record.schema.json    platformula.source-record/v1
protocols/piecepipe/piecepipe.manifest.schema.json + PIECEPIPE.md
protocols/index/index.schema.json              platformula.index/v1
threadlocker/workthread.schema.json            + THREADLOCKER.md
registry/resources/resource.schema.json        + storage-adapters.json, capabilities.json
runtime/hermes/HERMES.md, knowledge/obsidian/OBSIDIAN.md, sideclaw/SIDECLAW.md
```

## Tests

```
python3 platformula/tests/run_all.py [--json] [-v]
```

Suites: static validation, JSON-schema validation, ingest fixture, source
harvester, PiecePipe round trip + corruption rejection, ThreadLocker fixture,
Hermes/Obsidian discovery, monorepo index + `pla-status` smoke (which drives
the real CLIs end to end in a temporary workspace).
