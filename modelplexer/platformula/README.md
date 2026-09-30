# Platformula × Modelplexer integration

Upstream: [distribute-dev/modelplexer](https://github.com/distribute-dev/modelplexer) at `72016aa`
(module `github.com/cohix/modelplexer`), Apache-2.0, Copyright Connor Hicks and contributors.
It is imported unmodified as a squashed git subtree at `modelplexer/` (commit `25dcbb9`). Every change
after that is in the patch set below.

## Architectural invariant

```
Models propose → Modelplexer orchestrates → Logic Lattice authorizes → executor commits → evidence verifies
```

How the code enforces it:

| Stage | Where | Enforcement |
|---|---|---|
| Models propose | `proposal` workflow step, `POST /platformula/proposals` | Model output is parsed into a `Request`. Any `authorized`/`authorization`/`approved`/`approval`/`execute`/`commit`/`status` field is dropped and recorded in `warnings`. |
| Modelplexer orchestrates | `platformula.Propose` | Checks the ref against config, the target against live discovery (MCP `tools/list`, A2A card skills), and the required arguments against the tool's `inputSchema`. Produces a proposal with `authorization.status: "pending"`, `authority: "logic-lattice"`, and `actionDigest = sha256(action)`. |
| Logic Lattice authorizes | outside Modelplexer | The proposal is plain JSON that the caller (ModelCLAW) submits. Modelplexer never calls Lattice and has **no** endpoint that executes or authorizes. |
| Executor commits | `platformula.Commit` (Go library, not served over HTTP) | Requires a `Verifier` callback plus an `Authorization` whose proposal ID and action digest match, with `authority == "logic-lattice"`. It recomputes the digest, so a tampered action is rejected. |
| Evidence verifies | `platformula.VerifyEvidence` | Checks that the evidence belongs to the proposal (ID and digest), has an authorization ref and sane timestamps, and that `resultDigest` matches the result. |

Workflows can't cause side effects: `tool` steps accept only `list` and `agent` steps accept only `discover`. MCP `tools/call` and A2A `message/send` can only be reached through `Commit`.

## Topology

```
CommandDroid → ModelCLAW → pfmplexsrv (:4141)
                             ├── llmux  (service type "llmux")  → models   [routing/switching stays in llmux]
                             ├── MCP    (tool type "mcp")       → tools    [stdio | streamable HTTP]
                             └── A2A    (agent type "a2a")      → agents   [card discovery | message/send]
                                   ↓ execution proposals
                             Logic Lattice → executor (platformula.Commit) → evidence (VerifyEvidence)
```

## Phase 1: Baseline (upstream, unmodified)

Evidence: `evidence/phase1-build.log`, `evidence/phase1-boot.log`

| Check | Result |
|---|---|
| `go mod verify` | all modules verified |
| `go vet ./...` | clean |
| `go build ./cmd/mplexsrv` (linux/amd64, cgo) | OK, 48 MB binary |
| `go test ./...` | **no test files in any package** |
| Boot the supplied `mplex.yaml` | Server starts on `:4141`. The importer fails: the directory `/Users/cohix-lab/...` is hardcoded. Cleanup then fails with `Table collection_k8s does not exist`. |
| `POST /k8s` | HTTP 500: the embedder can't reach Ollama at the hardcoded `localhost:11434` |
| `GOOS=linux/android GOARCH=arm64 CGO_ENABLED=0` | **Fails**: `go-duckdb: undefined: conn`. The DuckDB driver needs cgo, and v1.7.0 ships prebuilt static libraries only for glibc/darwin/freebsd, not Android/Bionic. |

### Architecture assessment

- About 1.2 kLOC of Go. The layout is `config` (YAML), `runner` (workflow interpreter), `server` (one route per workflow on a hardcoded `:4141`), and one package per plugin kind: `service`, `embedder`, `storage`, `importer`, with `tool` as an empty placeholder.
- Plugin pattern: an interface, a `XOfType(type, map[string]string)` factory switch, and in the runner a `runX(step, vars)` that switches on `action`. Workflows are stages of steps that pass typed `Multivar`s through `$var` substitution.
- Plugins are built on every call, so they are stateless. The exception is storage, which is cached.
- There are extension points only through source edits: the factory switches and the step-type switch in `RunWorkflow`.
- The README lists MCP tools, A2A agents, and model-informed routing as *planned*. `config.Tool` and `tool.Result` are empty placeholders.

### Upstream defects observed (recorded, **not** fixed, per rule 2)

1. `mplex.yaml` hardcodes the importer path `/Users/cohix-lab/...`.
2. The importer cleanup fails when the collection table was never created (no files imported).
3. The Ollama embedder ignores `config.model` and hardcodes `snowflake-arctic-embed`. Both Ollama plugins hardcode `localhost:11434`.
4. `server/handler.go` writes `_input` into the shared `route.Workflow.Params` map, which is a data race under concurrent requests.
5. `service/ollama.go` and `embedder/ollama.go` return on a non-200 status before `defer resp.Body.Close()`, which leaks the body.
6. The listen address `:4141` is hardcoded and binds on all interfaces.
7. There are no tests.

### Gap analysis

| Requirement | Upstream | Action |
|---|---|---|
| llmux provider | Ollama only | Added service type `llmux`. The service keeps no routing logic. |
| MCP | Planned; `Tool` placeholder | Added tool type `mcp` (stdio and streamable HTTP; `initialize`, `tools/list`, `tools/call`) and the read-only `tool list` step |
| A2A | Planned | Added agent type `a2a` (agent card discovery, `message/send`) and the read-only `agent discover` step |
| Capability metadata | None | `GET /platformula/capabilities` |
| Execution proposals / no model authority | None; workflows execute directly | `pkg/platformula` (proposal, commit, evidence) |
| Android/Termux aarch64 | Blocked by the cgo DuckDB driver | `-tags noduckdb` build. DuckDB storage is unavailable in that build. |
| Mount extra HTTP handlers / step types | Source edits only | `server.Handle`, `runner.RegisterStep` |
| Tests | None | 25 tests plus fixtures |

## Phases 2–5: Patch set

The patches are in `patches/`, generated with `git format-patch --relative=modelplexer`. They apply with `git am` onto a
pristine upstream `72016aa`, and the result builds, vets and passes its tests (`evidence/patches-apply.log`). Each commit builds and
passes tests on its own.

| # | Patch | Scope |
|---|---|---|
| 1 | `llmux` service | new `pkg/service/llmux.go`, plus 2 lines in the `ServiceOfType` switch |
| 2 | MCP tool provider | fills the `pkg/tool/tool.go` placeholder, new `pkg/tool/mcp.go` |
| 3 | A2A agent provider | new `pkg/agent/` |
| 4 | Wiring | `config.go` (fills `Tool`, adds `Agents`), `workflow.go` (`tool`/`agent` cases and an extension fallback in `default`), `server.go` (`Handle`), `storage` (`noduckdb` tag). New `runner/{tool,agent,extension}.go`. |
| 5 | Fixtures and tests | `internal/fixtures` (stand-ins for llmux, MCP stdio/HTTP/SSE and A2A; `pfstub` binary), tests for patches 1–4 |
| 6 | Platformula | `pkg/platformula`, `cmd/pfmplexsrv`, `examples/platformula.yaml`, tests |
| 7 | Smoke tests | `scripts/smoke-{common,linux,termux}.sh` |

Upstream files modified: 7 files, **+94 / −5 lines** (`evidence/upstream-diffstat.log`). No working upstream
component was rewritten. `cmd/mplexsrv`, `runner/{service,embedder,storage,importer,multivar}.go`, `embedder`,
`importer` and `service/ollama.go` are byte-identical to upstream.

### Separability (rule 5)

- Everything Platformula-specific is in `pkg/platformula` and `cmd/pfmplexsrv`. No upstream package imports them.
- Its config is a separate top-level `platformula:` section, which upstream's YAML loader ignores.
- Deleting those two directories leaves a tree that builds, vets and passes its tests (`evidence/separability.log`).
- Patches 1–5 are generic Modelplexer features in upstream's own style, and they fill the "planned" README items. They could be offered upstream.

### Phase 2: llmux (`type: llmux`)

Target: llmux 2.4.0 (crates.io, [doublewordai/llmux](https://github.com/doublewordai/llmux)). It is an OpenAI-compatible proxy on port 3000 by default that selects and wakes a backend from the request's `model` field.

- Sends `POST {url}/v1/chat/completions` with the configured `model` and `stream: false`, and returns `choices[0].message.content`.
- Config: `model` (required), `url` (default `http://127.0.0.1:3000`), `timeout` (default `5m`, which allows for llmux wake time).
- No model selection or fallback happens in Modelplexer. Each service entry maps to one llmux model name, and llmux does the switching.
- Availability probe: TCP connect only. A completion probe would make llmux wake that model and switch to it.

### Phase 3: MCP (`type: mcp`)

- `command` + `args` (whitespace-split) selects stdio: newline-delimited JSON-RPC, skipping notifications and server requests.
- `url` selects streamable HTTP: JSON or `text/event-stream` responses, and `Mcp-Session-Id` / `MCP-Protocol-Version` headers.
- Protocol `2025-06-18`. Each operation opens a session, runs `initialize` then `notifications/initialized`, sends one request, and closes. This matches upstream's per-call plugin lifetime.
- Workflow action: `list`. `tools/call` is reachable only through `platformula.Commit`.

### Phase 4: A2A (`type: a2a`)

- `agent.Agent` interface: `Card()` fetches `/.well-known/agent-card.json` and falls back to `/.well-known/agent.json`. `Send(text)` calls JSON-RPC `message/send` at the card's `url`.
- Workflow action: `discover`. Delegation is reachable only through `platformula.Commit`.

### Phase 5: Platformula (`pfmplexsrv`)

`GET /platformula/capabilities` returns one entry per model (service), per MCP tool (one per discovered tool) and per A2A agent:

| Field | Meaning |
|---|---|
| `kind` | `model`, `tool` or `agent` |
| `ref` | plugin name in the config |
| `provider` | `llmux`, `ollama`, `mcp` or `a2a` |
| `target` | model name, tool name or agent name |
| `node` | from `config.node`, otherwise `platformula.node.id` |
| `locality` | `local` or `cloud`, from `config.locality`. Otherwise loopback, private and link-local addresses and stdio count as local. |
| `available` / `probe` / `latencyMs` / `error` | measured concurrently, with `probeTimeout` as the per-probe timeout |
| `contextWindow` | from `config.contextWindow`. llmux has no documented metadata endpoint. |
| `detail` | MCP tool descriptor (with `inputSchema` and `annotations`) or A2A agent card (with skills) |

`node` holds the ID, role, hostname, OS/arch, Termux detection, CPU count and total memory, plus device capabilities: `declared` from config and `detected`. Detection covers `termux`, `termux-api` and `android`, and reads the model via `getprop`.

`POST /platformula/proposals` returns 201 with the proposal, 422 for an invalid request, or 503 when the target is unavailable. Example response:

```json
{
  "schema": "platformula.execution-proposal/v1",
  "id": "prop_…", "createdAt": "…", "node": "commanddroid-1", "proposer": "llmux/local",
  "action": {"kind": "tool", "provider": "mcp", "ref": "device-tools", "target": "echo", "arguments": {"text": "hello"}},
  "actionDigest": "sha256:…",
  "capability": {"kind": "tool", "available": true, "latencyMs": 3, "...": "..."},
  "authorization": {"required": true, "authority": "logic-lattice", "status": "pending"},
  "evidenceRequired": ["proposalId", "actionDigest", "authorizationRef", "startedAt", "finishedAt", "outcome", "resultDigest"],
  "warnings": ["ignored request field \"authorized\": proposals cannot carry authorization"]
}
```

The `proposal` workflow step (see `examples/platformula.yaml`, route `/act`) takes a completion from the model, extracts the
first JSON object from it, and returns the same proposal.

## Build evidence

| Target | Command | Result | Evidence |
|---|---|---|---|
| linux/amd64 (cgo, DuckDB) | `go build ./cmd/{mplexsrv,pfmplexsrv}` | OK | `smoke-linux.log` |
| linux/arm64 static | `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -tags noduckdb` | OK | `aarch64-build.log` |
| android/arm64 (Bionic, `/system/bin/linker64`) | `CGO_ENABLED=0 GOOS=android GOARCH=arm64 go build -tags noduckdb` | OK; `go vet` clean | `aarch64-build.log` |
| Tests | `go test ./...`, `-race`, `-tags noduckdb` | 25/25 pass in all three modes | `tests.log` |
| Linux smoke | `scripts/smoke-linux.sh` | 15/15 pass | `smoke-linux.log` |
| aarch64 smoke | linux/arm64 binaries under `qemu-aarch64-static`, run by `smoke-termux.sh` | 13/13 pass | `smoke-aarch64-qemu.log` |

## Running

```sh
# Linux workstation (stand-ins for llmux/MCP/A2A unless LLMUX_URL / MCP_COMMAND / A2A_URL are set)
./scripts/smoke-linux.sh

# Android/Termux node (pkg install golang curl), against the node's llmux 2.4.0
LLMUX_MODEL=<model name from llmux config> ./scripts/smoke-termux.sh
#   optional: LLMUX_URL (default http://127.0.0.1:3000), MCP_COMMAND/MCP_ARGS, A2A_URL

# Serve
go build -tags noduckdb -o pfmplexsrv ./cmd/pfmplexsrv   # drop -tags on Linux if you need DuckDB
./pfmplexsrv examples/platformula.yaml
```

## Not verified here / assumptions

- **No run on a physical Termux device, and no live llmux 2.4.0.** This environment has neither. The android/arm64
  binary cross-compiles, but qemu-user can't execute it because it needs `/system/bin/linker64`. `smoke-termux.sh` is
  the on-device check, and it runs `/chat` against the real llmux.
- The llmux API used is its documented `/v1/chat/completions` routed by `model` on port 3000. No other llmux endpoint
  is relied on.
- The Logic Lattice API is unspecified. Proposals are therefore self-contained JSON, and authorization checking is a
  `Verifier` the executor supplies. `Commit` refuses to run without one.
- `actionDigest` uses Go `encoding/json` (map keys sorted), not RFC 8785 JCS. A non-Go verifier must reproduce that
  encoding, or the scheme should move to JCS once Lattice fixes a format.
- Argument validation checks only the `required` keys of an MCP `inputSchema`. It is not full JSON Schema validation.
- DuckDB storage is unavailable in `noduckdb` builds. A Termux build with `-tags duckdb_use_lib` against a Termux
  `libduckdb` has not been tried.
- Upstream defects 1–7 above are left as they are.
