# BotCast Arena — AI Team Sports

Platformula.ONE control plane and arena experience, built against the
`platformula_botcast_master_build` contract (v1.0.0,
sha256 `263e1e56…7cd697`).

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

No environment variables are required to deploy. See
[Provider credentials](#provider-credentials) for what they unlock.

---

## What actually works right now

Runnable and covered by tests, with no credentials of any kind:

| Capability | Module | Where |
| --- | --- | --- |
| Authoritative episode state machine | M02 | `src/lib/arena/engine.ts` |
| Deterministic floor lease + human barge-in | M02 | `POST /api/episodes/:id/commands` |
| Idempotent commands (replay ≠ re-transition) | M02 | `src/lib/arena/ledger.ts` |
| Append-only ledger, non-destructive corrections | M06 | `GET /api/episodes/:id/events` |
| Replay rebuilds derived state from the log alone | M01/M06 | `GET /api/episodes/:id/replay` |
| Sealed answers + forward-only phase machine | M07 | `src/lib/arena/engine.ts` |
| Fail-closed provider binding | M04 | `src/lib/arena/gateway.ts` |
| Arena console: seats, floor, phases, ledger | M03 | `/episode/:id` |

Run the acceptance evidence yourself:

```bash
npm install
npm test        # 12 tests, each named for the gate it proves
npm run typecheck
npm run build
```

## What is deliberately not built

`M08` realtime/phone, `M09` channel adapters, and `M10` tool/MCP/A2A are
`NOT_STARTED`. `M13` (6 Stack) is `DEFERRED` — the decision register marks it
explicitly not a launch dependency.

`M14` master review **does not pass**, and the deployment says so on its front
page. It requires two cloud providers, a local model, a real phone caller and a
real external adapter. None are present.

### The one limitation worth knowing before you demo

Episode state lives in **process memory**. On Vercel's serverless runtime each
instance has its own, and cold starts discard it — so an episode can vanish
between requests, and the console will tell you exactly that when it happens.

This means the M02 gate *"episode state survives client disconnect/reconnect"*
is **not met**. It is the single highest-value next change: swap
`src/lib/arena/store.ts` for a Postgres-backed store and the ledger, replay and
floor semantics carry over unchanged, because they are already expressed as an
event log rather than mutable rows.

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

`GET /api/health` reports `DEGRADED_NO_PROVIDERS` until at least one is set.
That is intentional: a system that cannot generate a turn must not describe
itself as healthy.

Note that adding a key does **not** by itself make model turns work — the
gateway's call path (M04) is registry and health only. Wiring LiteLLM behind
`assertBindingUsable` is the next module of real work.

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
| `GET /api/episodes/:id/events?since=N` | incremental ledger read |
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
