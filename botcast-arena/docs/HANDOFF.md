# Module Handoff Review

Build contract **v1.0.1**, sha256
`63630c4df02adf8bdaa902eb0149ce9666d1a620f39c88a45c1e65a471751f15`, vendored at
`contracts/platformula_botcast_master_build.v1.0.1.json` and hash-verified by
`tests/integrity.test.ts`.

Reviewer: implementing session. Review timestamp: 2026-08-16.

**Release verdict: DO NOT RELEASE.** M14 master review does not pass. The
blockers are external dependencies, not unfinished code — they are listed in
full at the end.

---

## How to reproduce every claim below

```bash
cd botcast-arena
npm ci
npm run typecheck                 # clean
BOTCAST_DEV_STORE=file npm test   # 46 passing, 0 failing
TEST_DATABASE_URL=postgresql://... npm run test:pg   # 5 passing, real Postgres
npm run build                     # production build succeeds
```

`npm run test:pg` requires `TEST_DATABASE_URL`. It **skips loudly** when unset
rather than passing vacuously — a skipped durability suite is not evidence.

Verification environment: PostgreSQL 16 on `127.0.0.1:55432`, Node 22.22.2.

---

## Acceptance results

### PASS — proven by executable evidence

| Module | Gate | Evidence |
| --- | --- | --- |
| M01 | Replay recreates identical derived state | `replay.test.ts` — replayed state deep-equals live state |
| M01 | SEAT_ASSIGNED carries the complete immutable snapshot | `replay.test.ts` — all 17 v1.0.1 `required_payload.seat` keys asserted present on every event |
| M01 | Replay needs no seed roster or registry | `replay.test.ts` — `materialize()` has no seed parameter; run with both registries spliced empty |
| M01 | No provider field in canonical Persona | `acceptance.test.ts` — every persona scanned for provider/model keys |
| M02 | Only the lease holder publishes | `acceptance.test.ts` — non-holder gets `FLOOR_NOT_HELD` naming the actual holder |
| M02 | Duplicate commands cause no second transition | `acceptance.test.ts` + `postgres.test.ts` — head unchanged, original events returned |
| M02 | **Episode state survives disconnect/reconnect** | `postgres.test.ts` — every in-process handle discarded, state rebuilt from Postgres alone |
| M02 | Material commands traceable to actor and result | `acceptance.test.ts` — `command_id` and actor asserted on emitted events |
| M02 | Refused commands apply no partial transition | `acceptance.test.ts` — no `FLOOR_GRANTED` written on refusal |
| M05 | Persona rebinds providers without identity change | `acceptance.test.ts` — binding moves, `persona_id`/`display_name` hold |
| M05 | Rebinding never mutates SEAT_ASSIGNED | `acceptance.test.ts` — snapshot JSON byte-compared before/after |
| M06 | Corrections supersede, never edit | `acceptance.test.ts` + live Postgres query — original text intact in the row |
| M06 | Corrections require authorized approval | `acceptance.test.ts` — proposal changes nothing; outsider gets `NOT_AUTHORIZED` |
| M06 | Replay reproduces correction/approval lineage | `replay.test.ts` — proposal and decision sequences both survive |
| M06 | Registry drift does not alter replay | `replay.test.ts` — personas renamed, providers dropped, replay identical |
| M12 | Critical failures surface explicitly | live run — 503 + `PERSISTENCE_UNAVAILABLE` with no store |

### Verified by live execution (not only unit tests)

Run in production mode against a real PostgreSQL server:

| Check | Result |
| --- | --- |
| `NODE_ENV=production`, no `DATABASE_URL` | `503 UNAVAILABLE_NO_DURABLE_STORE`; episode creation refused `PERSISTENCE_UNAVAILABLE` |
| `NODE_ENV=production` + `BOTCAST_DEV_STORE=file` | **Still refused.** The dev adapter cannot become production persistence |
| `VERCEL_ENV=preview` + `BOTCAST_DEV_STORE=file` | Still refused — both deploy signals are honoured |
| Correction proposed | `status=PROPOSED`, `superseded=false` |
| Unauthorized approval | `NOT_AUTHORIZED`, `fail_closed=true` |
| Authorized approval | `status=APPROVED`, `superseded=true`, `decided_by=moderator-1` |
| Original row after approval | `The figure is 41 percent.` — unchanged in Postgres |
| Replay vs live | seats, turns and corrections all match exactly |
| Postgres contents | 55 events across 5 episodes, sequences gapless and unique |

### BLOCKED — external dependency missing

| Module | Gate | Exact blocker |
| --- | --- | --- |
| M04 | Two cloud providers and one local model complete distinct turns | No API keys. `api.anthropic.com` reachable (401 observed only); `api.openai.com` blocked by sandbox network policy |
| M12 | Per-seat and per-episode cost visible | Requires `BOTCAST_MODEL_PRICING` **and** real provider calls |

### NOT_STARTED

M08 (realtime/phone), M09 (channel adapters), M10 (tool/MCP/A2A). M13 is
`DEFERRED` per the decision register. M07 blinded judging and M03 multi-human
presence are not implemented.

---

## Unresolved defects and objections

**AUDIT-001 — fabricated acceptance evidence (FIXED this session).** The status
matrix was first written citing `tests/replay.test.ts`, `tests/postgres.test.ts`
and `tests/imports.test.ts` before any of those files existed. The claim
preceded the verification. All three now exist and run; `tests/integrity.test.ts`
now fails the build if any acceptance result cites a test file that is not on
disk, so this class of defect cannot recur silently.

**DEFECT-002 — sealed answer text leaked through the idempotency fingerprint
(FIXED this session).** `SUBMIT_SEALED_ANSWER` stamped a `__cmd_fingerprint`
onto its own event payload containing the raw command JSON — including the
sealed text — so the text was readable through the events API before reveal,
despite `redactSealedAnswers` stripping the `sealed_text` field. The fingerprint
is now a SHA-256 digest. Found by `acceptance.test.ts`.

**Open objection (M04).** M04 cannot reach PASS on assertion. Its call path is
unit-tested against a stubbed transport shaped like a real Anthropic response;
that proves telemetry extraction, **not** that a live call succeeds. No
successful provider completion has been observed in this build.

**Deviation from preferred substrate.** The contract names LiteLLM as the
preferred gateway. It is **not installed**; providers are called directly over
HTTPS. Same for LiveKit, Open WebUI, LibreChat, Abacus.AI and AnythingLLM — none
integrated. See `docs/BUILD_INTEGRITY_AUDIT.md`.

---

## Changed files

**Contract adoption (v1.0.0 → v1.0.1)**
- `contracts/platformula_botcast_master_build.v1.0.1.json` — vendored, hash-pinned
- `src/lib/contracts/persona.ts` — `SeatSnapshot` (immutable) split from `DerivedSeat`
- `src/lib/contracts/episode.ts` — `authorized_moderators`, `PublishedTurn`, `CorrectionRecord`
- `src/lib/contracts/events.ts` — `SEAT_REBOUND`/`SCOPE_CHANGED`/`DEACTIVATED`/`REPLACED`, `CORRECTION_PROPOSED`/`APPROVED`/`REJECTED`
- `src/lib/contracts/primitives.ts` — `PERSISTENCE_UNAVAILABLE`, `CONCURRENT_MODIFICATION`, `NOT_AUTHORIZED`, `CORRECTION_NOT_PENDING`
- `src/lib/contracts/modules.ts` — per-gate acceptance results

**Durability**
- `src/lib/arena/store/{types,postgres,file,index}.ts` — new
- `src/lib/arena/service.ts` — new; command execution with concurrency retry
- `src/lib/arena/engine.ts` — rewritten as a pure reducer plus pending-event producer
- `src/lib/arena/{store.ts,ledger.ts}` — **deleted** (volatile in-memory store)

**Gateway, API, UI**
- `src/lib/arena/gateway.ts` — real call path, retries, measured telemetry
- `src/app/api/episodes/[id]/turns/route.ts` — new
- `src/app/api/**` — moved onto the service layer
- `src/app/{page,status/page,episode/[id]/console}.tsx` — new shapes, correction controls

**Tests and docs**
- `tests/{acceptance,replay,postgres,integrity}.test.ts`, `tests/helpers.ts`
- `docs/BUILD_INTEGRITY_AUDIT.md`, `docs/HANDOFF.md`

---

## Deployment handoff

Prepared, **not executed** — deployment was explicitly deferred until the gates
above passed, and two blockers remain outside this environment:

- `api.vercel.com` returns 403 at the sandbox proxy; no `VERCEL_TOKEN`.
- GitHub token is scoped to `proclean808/phoneclaw`; `POST /user/repos` → 403.

`scripts/bootstrap.sh` performs repo creation, push, link and production deploy
from a machine with `gh` and `vercel` authenticated.

**A Postgres database must be provisioned before the first deploy.** With no
`DATABASE_URL` the deployment will serve 503 on every route by design. Set
`DATABASE_URL` in the Vercel project; the schema is created automatically on
first use.

Optional: provider keys (`ANTHROPIC_API_KEY`, …) to move seats out of `BLOCKED`,
and `BOTCAST_MODEL_PRICING` to make cost telemetry non-null.
