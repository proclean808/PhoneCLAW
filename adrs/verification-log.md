# Verification log

Open verification items raised at phase acceptance. These are not phase
failures — they are checks that require an environment this workspace does not
have, recorded so they are not lost.

## Phase 1A

| Id | Item | Status |
| --- | --- | --- |
| P1A-VERIFY-001 | Run `test_control_plane.py` against the supported preview environment and Mongo instance | **Open** — blocked on environment |
| P1A-VERIFY-002 | Run `test_roundtrip.py` against the supported preview environment and Mongo instance | **Open** — blocked on environment |
| P1A-VERIFY-003 | Confirm generated `contracts/hub-schema.json` produces no material diff after clean checkout and regeneration | **Passed** 2026-08-05 |
| P1A-VERIFY-004 | Confirm Kotlin schema consumption rejects unknown enum values, and incompatible schema versions fail closed | **Open** — no consumer exists yet |

### P1A-VERIFY-001 / 002 — why still open

Both suites resolve `EXPO_PUBLIC_BACKEND_URL` from `frontend/.env` and issue
HTTP requests to a running preview deployment backed by Mongo. This workspace
has neither, and `requests` is not installed. They were not run, and no claim is
made about them beyond the static review below.

Static review of the Phase 1A/1B diff against their assertions:

- `test_control_plane.py::test_control_plane_status` asserts `capabilities >= 9`
  and `rules >= 8`. Seeds moved 9 → 10 and 8 → 9 (adding `model.invoke` and
  `pol-approve-model-invoke`), so both still hold.
- `test_approval_lifecycle` posts an `fs.write` approval with no disclosure. The
  new disclosure requirement is scoped to `capability_id == "model.invoke"`, so
  that path is untouched.
- Every new `Approval` field is optional with a default, so approvals written
  before Phase 1A still deserialize.

This review is not a substitute for execution. It narrows the risk; it does not
close the item.

### P1A-VERIFY-003 — passed

`python backend/scripts/export_hub_schema.py` followed by
`git diff --quiet -- contracts/hub-schema.json` exits 0: regeneration is
byte-identical. This is now enforced by
`test_hub_phase1b.py::TestSchemaRegeneration::test_regeneration_produces_no_diff`,
so drift fails the suite rather than waiting for a manual check.

### P1A-VERIFY-004 — still open; both prerequisites now resolved

The Kotlin/Compose client is Phase 3 work and does not exist, so there remains
nothing to verify consumption *against*. The two prerequisites raised here were
resolved by Phase 1C-0, so the contract the client must honour is now specified
rather than implied:

1. **Schema versioning — resolved.** Every root object and the exported schema
   carry `schema_version {major, minor}`. `hub/versioning.py` defines
   negotiation, and incompatible majors are rejected before deserialization.
2. **Unknown-enum policy — resolved.** Enums are split into a security registry
   (unknown member fails closed) and an informational registry (unknown member
   preserved, granting no behaviour). Both registries are derived from the
   Literal types themselves, so they cannot drift from the contract.

What a Kotlin consumer must implement to close this item:

- Reject a payload with no `schema_version`.
- Reject a `major` it does not speak; never migrate implicitly.
- Accept a newer `minor` only while ignoring unrecognized fields and failing
  closed on any unknown security-enum member.
- Refuse an approval whose `schema_fingerprint` differs from the contract it
  was built against.

## Phase 1B

> **Milestone label: Phase 1B implementation complete; live-provider
> verification pending.**

Recorded SSE fixtures establish deterministic protocol, parser, timeout,
cancellation and failure-path behaviour. They do **not** establish that the
current Anthropic endpoint, headers, model configuration, authentication and
live stream semantics work end to end. That distinction is the whole of
P1B-VERIFY-001.

| Id | Item | Status |
| --- | --- | --- |
| P1B-VERIFY-001 | One live Anthropic smoke test with secrets redacted from logs | **Open** — no credential in this workspace |

### P1B-VERIFY-001 — required closure evidence

One controlled live execution with `PF1_LIVE_SMOKE=1`, `ANTHROPIC_API_KEY`,
`PF1_ANTHROPIC_MODEL` and `PF1_MODEL_PRICES` set. The run must establish:

1. The approval hash matches the dispatched request.
2. The configured model is the model actually invoked.
3. Streaming reaches `COMPLETED`.
4. Provider-reported usage and estimated cost are retained separately.
5. The API key appears nowhere in stdout, stderr, events, exception data or
   persisted evidence.
6. Cancellation closes the live upstream connection — as a separate bounded
   test, unless that test would create unjustified spend.

`test_hub_phase1b.py::test_live_anthropic_smoke` is written and skips unless
`PF1_LIVE_SMOKE=1` plus `ANTHROPIC_API_KEY`, `PF1_ANTHROPIC_MODEL` and
`PF1_MODEL_PRICES` are all set. It performs one real call and asserts the API
key appears in neither the event graph nor captured stdout. It has never been
executed — no live call to any provider has been made from this workspace.

Every other item on the Phase 1B evidence list runs offline against recorded
protocol fixtures in `backend/tests/fixtures/anthropic/`.
