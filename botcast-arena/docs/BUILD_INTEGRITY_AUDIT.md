# Build Integrity Audit

Audit of `botcast-arena/` against the real-software-only directive.

Rule applied throughout: **the repository and its verified installed
dependencies determine what exists; architecture documents determine what
should exist.** A name appearing in the build contract is not evidence of an
implementation.

Audit date: 2026-08-16. Method: `node_modules` inspection for versions and
licenses, `grep` over `src/` for imports and name contamination, live network
probes for provider reachability.

---

## 1. VERIFIED_EXISTING

Real code and dependencies physically present and verified in this repository.

### Installed third-party dependencies

Versions read from `node_modules/<pkg>/package.json`, not from the declared
range.

| Package | Installed | License | Integration surface |
| --- | --- | --- | --- |
| `next` | 16.3.1 | MIT | App Router, route handlers, build |
| `react` | 19.1.0 | MIT | UI |
| `react-dom` | 19.1.0 | MIT | UI |
| `zod` | 3.25.76 | MIT | Runtime contract validation (M01) |
| `pg` | 8.23.0 | MIT | Postgres client for the event store (M02/M06/M11) |
| `tsx` | 4.23.12 | MIT | Test runner (dev only) |
| `typescript` | 5.9.3 | Apache-2.0 | Typecheck (dev only) |

`npm audit`: 0 vulnerabilities.

### Real infrastructure verified by execution

| Thing | Verification |
| --- | --- |
| PostgreSQL 16 | Cluster initialised and running locally on `127.0.0.1:55432`; `SELECT 1` returned. Used to execute the Postgres store tests. |
| `api.anthropic.com` reachability | HTTPS reachable through the sandbox proxy; returns `401` unauthenticated. Confirms transport and endpoint shape only — **no successful completion has been observed.** |

### First-party code written and present in this repo

Every item below is code in `src/`, not a concept:

- Canonical contracts and taxonomies — `src/lib/contracts/*.ts`
- Event-sourced reducer `materialize()` and `ArenaEngine` — `src/lib/arena/engine.ts`
- Postgres event store — `src/lib/arena/store/postgres.ts`
- Local-development file store, production-refusing — `src/lib/arena/store/file.ts`
- Store resolver with fail-closed selection — `src/lib/arena/store/index.ts`
- Command service with optimistic-concurrency retry — `src/lib/arena/service.ts`
- Provider gateway, registry and direct call path — `src/lib/arena/gateway.ts`
- HTTP surface — `src/app/api/**`
- Arena console UI — `src/app/**`

---

## 2. SPEC_ONLY

Named concepts with **no implementation in this repository**. None of these are
imported, called, or depended on by any shipped code.

| Name | Status here |
| --- | --- |
| PhoneCLAW | Not a dependency. It is the enclosing git repository's name; `botcast-arena/` imports nothing from it (verified by grep for parent-relative imports). |
| SHUT AI | No code. Never referenced. |
| AlphaBetaBots | No code. Appears only as the human-readable label of `M13_EDGE_OPTIONAL_6STACK` in the status matrix, marked `DEFERRED`. |
| 6 Stack | No code. Same single matrix label. Not a launch dependency. |
| Ledger Trace | No code. Never referenced. The append-only log in this repo is `EventStore`/`materialize()` and is not claimed to be this component. |
| CQP / Continuous Qualified Presence | No code. Never referenced. |
| Joust / Gauntlet | No engine of this name. `M07` exists as a **round-phase state machine and answer-sealing mechanism only**; the contract's module title is retained as a label. Blinded judging is `NOT_STARTED`. |
| Persona Pack | Implemented **as a local zod schema in this repo** (`src/lib/contracts/persona.ts`), not as any external product or package. The name denotes our own type, nothing more. |
| Floor Manager | No component of this name. Floor control exists as lease logic inside `ArenaEngine`; it is not a separate service. |
| Agent Octagon | No code. Never referenced. |

**Name-contamination scan result:** the only matches across `src/`, `scripts/`
and `docs/` are the two `M13` matrix labels above. No spec name is imported,
instantiated, or presented as working software.

---

## 3. BLOCKED_OR_UNVERIFIED

Dependencies and integrations that are **not** verified, with the exact blocker.

### Preferred substrates from the build contract — none integrated

The contract names these as preferred infrastructure. **None is installed or
called by this repository.** This is a real deviation, recorded rather than
glossed:

| Substrate | Contract role | Actual status here |
| --- | --- | --- |
| LiteLLM | Preferred model gateway substrate | **NOT INTEGRATED.** `src/lib/arena/gateway.ts` calls provider HTTP APIs directly. Not verified, not installed, no version pinned. |
| LiveKit | Preferred realtime/SIP substrate | **NOT INTEGRATED.** M08 is `NOT_STARTED`. |
| Open WebUI | Preferred shared-room UI donor | **NOT INTEGRATED.** The console is an original implementation against BotCast APIs; no donor code was copied, so no license review is owed. |
| LibreChat | Alternate donor / MCP patterns | **NOT INTEGRATED.** |
| Abacus.AI | Optional managed execution/voice | **NOT INTEGRATED.** |
| AnythingLLM | Optional memory/RAG substrate | **NOT INTEGRATED.** |
| OpenRouter | Supported routing option | Registry entry only. **No call has ever been made.** |
| Ollama / llama.cpp | Local inference | Registry entry only. **No endpoint registered, no call made.** |

Any future use of these requires the directive's verification step first:
confirm the real package/repository, pin a version or commit, record the
license, and document the integration surface.

### Provider access

| Provider | Blocker |
| --- | --- |
| Anthropic | No `ANTHROPIC_API_KEY`. Endpoint reachable (401 observed); **no successful completion observed.** |
| OpenAI | No key **and** `api.openai.com` is blocked by the sandbox network policy (`000` from proxy). Call path implemented but **entirely unexercised**. |
| Google, xAI, OpenRouter | No keys. Unexercised. |
| Ollama / local | No endpoint registered. Unexercised. |

Consequence: the M04 gate *"two real cloud providers and one real local model
complete distinct turns"* is **BLOCKED**, and is recorded as such.

### Deployment

| Thing | Blocker |
| --- | --- |
| Vercel API | `api.vercel.com` returns 403 at the sandbox proxy; no `VERCEL_TOKEN`. No deployment has been performed or attempted. |
| New GitHub repository | Session token is scoped to `proclean808/phoneclaw`; `POST /user/repos` returns 403. No repository has been created. |

---

## Defect found by this audit

**AUDIT-001 — fabricated acceptance evidence in the status matrix.**

`src/lib/contracts/modules.ts` was written citing `tests/replay.test.ts`,
`tests/postgres.test.ts` and `tests/imports.test.ts` as evidence for `PASS`
verdicts on M01, M02, M05, M06 and M11. **Those files did not exist when the
matrix asserted the results.** Only `tests/acceptance.test.ts` existed, and it
was itself broken by the engine rewrite.

This is precisely the "fabricated acceptance evidence" the directive prohibits:
the claim preceded the verification.

Remediation: the cited tests were written and executed, and no `PASS` remains in
the matrix unless a named test covering that gate actually runs green. Gates
whose tests could not be run are marked `BLOCKED` or `NOT_STARTED` with the
blocker stated. See `docs/HANDOFF.md` for the post-remediation results.
