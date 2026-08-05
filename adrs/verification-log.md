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

### P1A-VERIFY-004 — open, no consumer yet

The Kotlin/Compose client is Phase 3 work and does not exist, so there is
nothing to verify consumption against. Two prerequisites are worth settling
before that client is written, because both are cheaper to design in than to
retrofit:

1. **Schema versioning.** `contracts/hub-schema.json` currently carries no
   version field. A consumer cannot fail closed on an incompatible schema it
   cannot identify.
2. **Unknown-enum policy.** `HubEventType` and `BlockedReason` are closed
   literal unions. The wire behaviour on an unknown member is unspecified —
   the Kotlin client must reject rather than coerce, and that has to be stated
   in the contract before it is implemented.

Neither is authorized work yet; they are recorded here as inputs to Phase 3.

## Phase 1B

| Id | Item | Status |
| --- | --- | --- |
| P1B-VERIFY-001 | One live Anthropic smoke test with secrets redacted from logs | **Open** — no credential in this workspace |

`test_hub_phase1b.py::test_live_anthropic_smoke` is written and skips unless
`PF1_LIVE_SMOKE=1` plus `ANTHROPIC_API_KEY`, `PF1_ANTHROPIC_MODEL` and
`PF1_MODEL_PRICES` are all set. It performs one real call and asserts the API
key appears in neither the event graph nor captured stdout. It has never been
executed — no live call to any provider has been made from this workspace.

Every other item on the Phase 1B evidence list runs offline against recorded
protocol fixtures in `backend/tests/fixtures/anthropic/`.
