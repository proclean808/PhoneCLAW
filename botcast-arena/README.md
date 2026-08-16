# BotCast Arena — AI Team Sports

Platformula.ONE control plane and arena experience, built against the
`platformula_botcast_master_build` contract (**v1.0.1**, sha256
`63630c4d…751f15`), vendored at
`contracts/platformula_botcast_master_build.v1.0.1.json` and hash-verified in CI.

The build principle from that contract is the one that shapes this repo:
**compose commodity substrate, build only the proprietary control plane** — and
**never report inferred success**. What is built is built; what is not is
reported as `NOT_STARTED` or `BLOCKED` at `/status` and `GET /api/modules`.

---

## Deploying

This repository builds and deploys as a standard Next.js app on Vercel.

**Fastest path** — from a machine logged into `gh` and `vercel`:

```bash
./scripts/bootstrap.sh "botcast-arena-ai-team-sports"
```

That creates the GitHub repo, pushes, links a Vercel project, and runs a
production deploy.

**Or deploy without GitHub at all:**

```bash
npm install
vercel deploy --prod
```

**Or import in the Vercel dashboard.** Framework preset: Next.js. No root
directory override is needed once this app is at the repo root; if you keep it
as a subdirectory, set **Root Directory** to `botcast-arena`.

**`DATABASE_URL` is required.** Provision a Postgres database and set it in the
Vercel project before the first deploy — without it every route returns `503` by
design, and the app will not fall back to volatile storage. The schema is
created automatically on first use. Provider keys are optional; see
[Provider credentials](#provider-credentials) for what they unlock.

---

## What actually works right now

Runnable and covered by tests, with no credentials of any kind:

| Capability | Module | Where |
| --- | --- | --- |
| Authoritative episode state machine | M02 | `src/lib/arena/engine.ts` |
| Durable Postgres event log | M02/M06/M11 | `src/lib/arena/store/postgres.ts` |
| Deterministic floor lease + human barge-in | M02 | `POST /api/episodes/:id/commands` |
| Idempotent commands, durable across instances | M02 | `src/lib/arena/service.ts` |
| Correction authority: PROPOSED → APPROVED/REJECTED | M06 | `src/lib/arena/engine.ts` |
| Replay rebuilds state from the log alone | M01/M06 | `GET /api/episodes/:id/replay` |
| Immutable seat snapshots + rebind/scope/replace events | M05 | `src/lib/contracts/persona.ts` |
| Sealed answers + forward-only phase machine | M07 | `src/lib/arena/engine.ts` |
| Fail-closed provider binding + measured telemetry | M04 | `src/lib/arena/gateway.ts` |
| Arena console: seats, floor, phases, corrections | M03 | `/episode/:id` |

Run the acceptance evidence yourself:

```bash
npm install
npm run typecheck
export TEST_DATABASE_URL=postgresql://...      # a real Postgres
export BOTCAST_SEAL_KEY=$(openssl rand -hex 32)
BOTCAST_DEV_STORE=file npm test   # 69 tests, each named for the gate it proves
npm run attest                    # re-derive evidence/attestation.json (tree-hash)
npm run build
```

`test:pg` needs `TEST_DATABASE_URL` and **skips loudly** without it — a skipped
durability suite is not evidence that state is durable.

See [`docs/HANDOFF.md`](docs/HANDOFF.md) for per-gate PASS/BLOCKED results and
[`docs/BUILD_INTEGRITY_AUDIT.md`](docs/BUILD_INTEGRITY_AUDIT.md) for what is
real code versus architecture concept.

## What is deliberately not built

`M08` realtime/phone, `M09` channel adapters, and `M10` tool/MCP/A2A are
`NOT_STARTED`. `M13` (6 Stack) is `DEFERRED` — the decision register marks it
explicitly not a launch dependency.

`M14` master review **does not pass**, and the deployment says so on its front
page. It requires two cloud providers, a local model, a real phone caller and a
real external adapter. None are present.

### Persistence is required, and there is no fallback

Authoritative episode state is a **Postgres append-only event log**. Set
`DATABASE_URL` before deploying.

With no `DATABASE_URL` a deployed instance returns `503` on every route and
refuses to create episodes, rather than holding state in memory. The local
file adapter (`BOTCAST_DEV_STORE=file`) is for development only and is
**refused outright** in any deployed environment — including Vercel preview
builds. That refusal is deliberate: a fail-closed architecture stops being
fail-closed the moment there is one convenient way around it.

---

## Provider credentials

Set any of these in Vercel project settings to move seats out of `BLOCKED`:

| Variable | Provider |
| --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic |
| `OPENAI_API_KEY` | OpenAI |
| `GOOGLE_API_KEY` | Google Gemini/Vertex |
| `XAI_API_KEY` | xAI |
| `OPENROUTER_API_KEY` | OpenRouter |
| `OLLAMA_BASE_URL` | local models |

`BOTCAST_SEAL_KEY` (32 bytes, hex or base64) is required to accept sealed
answers. Without it a sealed submission is **refused** rather than stored in
the clear — see [Sealed answers](#sealed-answers).

`GET /api/health` reports `DEGRADED_NO_PROVIDERS` until at least one is set.
That is intentional: a system that cannot generate a turn must not describe
itself as healthy.

`POST /api/episodes/:id/turns` performs a real provider call and records
provider, served model id, request id, latency, token usage and attempts on the
published turn.

**No successful live provider completion has been observed in this build** — no
credentials were available. The path is unit-tested against a stubbed transport
shaped like a real response, which proves telemetry extraction, not that a live
call succeeds. M04 is recorded as `BLOCKED`, not `PASS`.

`cost_usd` is `null` unless `BOTCAST_MODEL_PRICING` supplies rates. No price
table ships with the app: a guessed rate would be fabricated telemetry.

---

## Sealed answers

A sealed answer's plaintext never enters the ledger. `SUBMIT_SEALED_ANSWER`
stores an AES-256-GCM envelope and a SHA-256 commitment; the engine decrypts at
reveal and writes the text into `SEALED_ANSWERS_REVEALED`.

That means replay after a reveal reproduces the answers from the log alone with
no key, while a point-in-time replay of history *before* the reveal shows only
commitments — which is what history actually held.

This replaced a redaction-based design. Redaction made the guarantee a property
of every reader forever, and one reader that forgot (an idempotency fingerprint)
broke it. It also left plaintext in database rows. `tests/sealed-leak.test.ts`
plants a run-unique sentinel and asserts zero occurrences across API responses,
event streams, raw logs, replay output, idempotency records, on-disk store,
console output, exception text and stack traces, and every Postgres row.

---

## API

| Route | Purpose |
| --- | --- |
| `GET /api/health` | M12 liveness, provider health, persistence posture |
| `GET /api/modules` | M14 module status matrix + master-review blockers |
| `GET /api/contracts` | M01 event, command and error taxonomies |
| `GET/POST /api/episodes` | list / create episodes |
| `GET /api/episodes/:id` | authoritative episode state |
| `POST /api/episodes/:id/commands` | the only mutation surface |
| `POST /api/episodes/:id/turns` | generate a turn through the seat's pinned binding |
| `GET /api/episodes/:id/events?since=N` | incremental ledger read (sealed answers are never in the log as plaintext) |
| `GET /api/episodes/:id/replay` | replay timeline + export |

Every failure returns the fail-closed error contract — `code`, `message`, the
`module_id` that refused, and `fail_closed: true` — so a caller can never read a
refusal as a success:

```json
{
  "ok": false,
  "error": {
    "code": "FLOOR_NOT_HELD",
    "message": "seat ep-x-s2 does not hold the floor (ep-x-s1 does)",
    "module_id": "M02_ARENA_CONTROL_PLANE",
    "fail_closed": true
  }
}
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the modules map onto
the code.
