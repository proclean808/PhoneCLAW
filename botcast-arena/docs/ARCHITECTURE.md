# Architecture

How the build contract's modules map onto this codebase, and which of their
acceptance gates are actually proven.

## Layering

```
src/lib/contracts/     M01 — schemas, event taxonomy, error taxonomy
   ↑ imported by everything, imports nothing
src/lib/arena/store/   M11 — durable event log (Postgres; dev file adapter)
   ↑
src/lib/arena/         M02/M04/M05/M06/M07 — engine, service, gateway, personas
   ↑
src/app/api/           HTTP surface over the service
   ↑
src/app/               M03 — arena console
```

`tests/integrity.test.ts` enforces the top edge mechanically: contracts may not
import from `arena` or `app`.

The M01 gate — *"every downstream module can consume the contracts without
importing another module's internal implementation"* — is structural here.
Everything imports `@/lib/contracts`, never a sibling's internals.

## Why the interesting decisions were made

**Persona carries no provider field.** `PersonaPack` in
`src/lib/contracts/persona.ts` has no `model_id`, no `provider`. The binding
lives on the seat snapshot, which is episode-scoped. This makes M05's rebinding gate true
by construction rather than by discipline — you cannot accidentally couple a
persona to a vendor, because there is nowhere to put it.

**The error taxonomy has no "degraded but continuing" member.** Every code in
`ErrorCode` is an explicit stop. The architecture principles forbid inferred
success, so the type system offers no way to express a soft failure.

**Commands are the only mutation surface, and the engine owns no state.**
`ArenaEngine.fromEvents()` builds a view from the log; `execute()` returns
*pending* events without sequence numbers; the store assigns sequences on
append. The engine is constructed per request and discarded. Because it never
holds durable state, there is nowhere for the view and the log to disagree —
which is what makes `materialize()` able to rebuild state from the log alone.

A consequence worth naming: a command that throws mid-apply may have mutated the
in-memory view, and that does not matter, because only the pending-event buffer
is persisted and it is discarded on refusal. The view dies with the request.

**Refusals are recorded.** A rejected command appends `FAILURE_SURFACED` before
throwing. A command that was tried and refused is part of the episode's history;
silently dropping it would make the ledger a record of successes only.

**Refused commands release their `command_id`.** Idempotency protects against
duplicate delivery, not against a caller fixing a bad payload. A command that
never produced a state transition leaves its id reusable.

**`SEAT_ASSIGNED` carries the whole immutable seat snapshot.** An earlier
version carried only `seat_id` and had `materialize()` look the seat up in a
seed roster. That made replay depend on state outside the log, and the replay
test caught it. Contract v1.0.1 formalises the fix as
`DEFECT-001-SEAT-REPLAY-DEPENDENCY`: the event now embeds all 17 required seat
fields, including a capability snapshot, so replay needs neither the persona
registry nor the provider registry. `materialize()` takes only events — there is
no seed parameter to pass, so the dependency cannot be reintroduced by accident.

**Seat changes are new events, never edits.** `SEAT_REBOUND`,
`SEAT_SCOPE_CHANGED`, `SEAT_DEACTIVATED` and `SEAT_REPLACED` move *derived*
seat state while the original `SEAT_ASSIGNED` payload stays byte-identical. This
is why the type system splits `SeatSnapshot` (immutable, in the event) from
`DerivedSeat` (computed, in memory) — you cannot mutate history because history
is a different type from the thing you hold.

**Only an approved correction supersedes anything.** `CORRECTION_PROPOSED`
records the request and changes nothing. `CORRECTION_APPROVED` carries the
`supersedes` link and requires the actor to be in `authorized_moderators`, which
is recorded on `EPISODE_CREATED` — so the authority set is itself replayable and
cannot be widened by editing config after the fact. Emitting a proposal is not
enough to rewrite derived truth; that was the point of splitting the states.

**The store fails closed, with no convenient way around it.** Postgres is the
production source of truth. Without `DATABASE_URL` a deployed instance refuses
to serve rather than downgrading. The file adapter is guarded twice — the
resolver will not select it when deployed, *and* its constructor throws — because
a single bypass is enough to turn a fail-closed system back into a best-effort
one.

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

51 tests across four files. `docs/HANDOFF.md` carries the per-gate table; the
short version:

- `tests/acceptance.test.ts` — floor control, idempotency, kill switches, sealed
  answers, minority reports, the correction authority chain, seat rebinding, and
  gateway telemetry and fail-closed behaviour.
- `tests/replay.test.ts` — DEFECT-001 regression. Replay with the persona and
  provider registries spliced empty, and again with personas renamed, must
  produce identical state.
- `tests/postgres.test.ts` — durability against a real PostgreSQL server:
  reconnect after discarding every handle, cross-instance idempotency, and a
  lost concurrency race rejected rather than renumbered. **Skips loudly**
  without `TEST_DATABASE_URL`.
- `tests/integrity.test.ts` — build-integrity guards: the vendored contract
  hash, no acceptance result citing a nonexistent test, no spec-only name in
  shipped code, no uninstalled substrate imported, no layering inversion.

Not met, and reported as such at `/status` and `GET /api/modules`:

- M04 — no live provider completion observed; unit-tested against a stub only.
- M03 — polling transport; no auth, so two humans are indistinguishable.
- M07 — blinded judging not implemented.
- M08/M09/M10 — not started.
- M14 — master review cannot pass without providers, phone, and a channel.

## The next module of real work

1. **Real provider completions.** The call path exists and records measured
   telemetry, but no live completion has been observed. Supply two provider keys
   and a local endpoint, then re-run; M04 stays `BLOCKED` until then.
2. **LiteLLM as the gateway substrate.** The contract prefers it; we call
   providers directly. `assertBindingUsable` is the seam to put it behind.
3. **Websocket transport** for M03, replacing the 3s poll.
4. **Authentication**, without which distinct humans are indistinguishable and
   the "two humans in one room" gate cannot be met.
