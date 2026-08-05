# PhoneCLAW DeX Shell D0 — architecture

D0 is a **read-only, reconstructable projection** of the PhoneCLAW control
plane. It renders state; it never originates it.

## Authority hierarchy

```
SQLite event ledger      authoritative persisted state
  ↓
Ledger projection        deterministic read model
  ↓
ControlPlaneService      local projection and subscription mediator
  ↓
DexShellViewModel        lifecycle-aware UI state holder
  ↓
Jetpack Compose          disposable, reconstructable presentation
```

The Vercel companion sits outside this hierarchy entirely: documentation and
sanitized observability only.

No UI component, Vercel function, browser client, preview fixture, Binder
client or Activity lifecycle callback may become an authoritative state source.

## Module split

| Module | Language | Why |
| --- | --- | --- |
| `:core` | Pure Kotlin/JVM | Ledger, projection, shell state and intents. **No Android dependency**, so the authoritative logic is testable on any JVM — no emulator, no SDK. |
| `:app` | Android + Compose | Activity, bound service, adaptive UI. |

This split is load-bearing, not cosmetic: the invariants that matter most
(determinism, fail-closed parsing, intents that cannot write) are proven by
plain JVM tests that run anywhere, including in a headless container.

`settings.gradle.kts` includes `:app` only when an Android SDK is present.
Without one, AGP cannot configure and would fail the whole build, hiding
`:core`'s results.

## How reconstruction works

Every projection is a fold over immutable, ordered events. That is what makes
DeX resize, Activity recreation, display attach/detach and process death safe:
the shell keeps nothing it cannot rebuild.

- `LedgerProjection.project()` has no clock, no randomness, and sorts every
  emitted collection by a stable key. Same events in, same digest out.
- Reconnect resumes from the last acknowledged event id. Resuming is
  **idempotent** because a fold over immutable events cannot double-apply.
- `SavedStateHandle` persists the selection slice only — never a job status,
  node trust level, lease, approval or execution evidence.

## Fail-closed behaviour

Every one of these stops the projection and surfaces an explicit state rather
than rendering partial data:

| Condition | Surfaced as |
| --- | --- |
| Unknown event type | `LedgerUnreadable` |
| Unknown enum inside a known event | `LedgerUnreadable` |
| Schema major this build does not speak | `IncompatibleSchema` |
| Broken hash chain | `LedgerUnreadable` |
| Event id gap or repeat | `LedgerUnreadable` |
| Malformed payload | `LedgerUnreadable` |
| Service died | `Disconnected(reason, lastAcknowledgedEventId)` |

There is no "skip the bad event and carry on" path. Skipping means the screen
silently disagrees with the ledger.

## Why intents cannot execute

`ShellIntent` is a **sealed interface in `:core`**. Sealed hierarchies are
closed to other modules, so the Android UI layer cannot add an
`ExecuteCapability` case — it would not compile. `ShellIntentTest` additionally
asserts the exact member set, so gaining or losing a case fails the build.

`EventLedger` exposes no write method. A holder of the binder cannot append an
event, start a job or approve anything, because no such method exists to call.
