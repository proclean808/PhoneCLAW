# Architecture

How the build contract's modules map onto this codebase, and which of their
acceptance gates are actually proven.

## Layering

```
src/lib/contracts/     M01 — schemas, event taxonomy, error taxonomy
   ↑ imported by everything, imports nothing
src/lib/arena/         M02/M04/M05/M06/M07 — engine, ledger, gateway, personas
   ↑
src/app/api/           HTTP surface over the engine
   ↑
src/app/               M03 — arena console
```

The M01 gate — *"every downstream module can consume the contracts without
importing another module's internal implementation"* — is structural here.
Everything imports `@/lib/contracts`, never a sibling's internals.

## Why the interesting decisions were made

**Persona carries no provider field.** `PersonaPack` in
`src/lib/contracts/persona.ts` has no `model_id`, no `provider`. The binding
lives on `Seat`, which is episode-scoped. This makes M05's rebinding gate true
by construction rather than by discipline — you cannot accidentally couple a
persona to a vendor, because there is nowhere to put it.

**The error taxonomy has no "degraded but continuing" member.** Every code in
`ErrorCode` is an explicit stop. The architecture principles forbid inferred
success, so the type system offers no way to express a soft failure.

**Commands are the only mutation surface.** `ArenaEngine.execute` appends to the
ledger and then folds the event into the materialized view — never the reverse.
That ordering is what makes `materialize()` able to rebuild state from the log
alone, which is the M01 replay gate.

**Refusals are recorded.** A rejected command appends `FAILURE_SURFACED` before
throwing. A command that was tried and refused is part of the episode's history;
silently dropping it would make the ledger a record of successes only.

**Refused commands release their `command_id`.** Idempotency protects against
duplicate delivery, not against a caller fixing a bad payload. A command that
never produced a state transition leaves its id reusable.

**`SEAT_ASSIGNED` carries the whole seat record.** An earlier version carried
only `seat_id` and had `materialize()` look the seat up in a seed roster. That
made replay depend on state outside the log, and the replay test caught it — the
rebuilt roster lost seat status. The event now carries the full record.

**Sealed answers are not in the readable event stream.** `SEALED_ANSWER_SUBMITTED`
records only that an answer exists. The text enters the ledger at
`SEALED_ANSWERS_REVEALED`, which the phase machine refuses before
`CLAIM_EXTRACTION`. Since phases only move forward, a seal cannot be re-opened.

**Scores have no total.** `ScoreCard` carries `factual`, `deliberation` and
`entertainment` separately with no aggregate field, per M07's requirement that
scores stay independently inspectable.

**Votes require a `weight_class`.** An imported reaction from an external channel
is an `EXTERNAL_SIGNAL`, never silently counted as a verified human vote.

## Gate status

Proven by `tests/acceptance.test.ts` (12 tests):

- M02 — only the lease holder publishes; second grant refused; barge-in revokes
  and frees; duplicate `command_id` produces no second transition; reused id
  with a different payload conflicts; kill switch blocks; refusals surface.
- M07 — sealed answers stay sealed until reveal is permitted; minority report
  survives.
- M06 — corrections supersede rather than delete.
- M01 — replay from the log recreates derived state.
- M04 — unconfigured provider fails closed.

Not met, and reported as such:

- M02 durability — in-process memory. Needs Postgres.
- M03 transport — polling, not websockets.
- M04 call path — registry and health only; no LiteLLM integration.
- M08/M09/M10 — not started.
- M14 — master review cannot pass without providers, phone, and a channel.

## The next module of real work

1. **Postgres-backed store.** Replace `src/lib/arena/store.ts`. The ledger is
   already an append-only event log, so this is an insert-per-event and a
   `materialize()` call on read — the semantics do not change.
2. **LiteLLM behind the gateway.** `assertBindingUsable` is the seam; a real
   call path goes behind it, recording provider, pinned model id, latency and
   token usage on `TURN_PUBLISHED`. Record those only when measured.
3. **Websocket transport** for M03, replacing the 3s poll.
