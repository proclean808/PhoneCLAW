# PhoneCLAW DeX Shell D0 — acceptance

D0 is complete only when every item below is evidenced by raw machine output.
`NOT_RUN` is a first-class result and is **never** rendered as a pass.

## Evidence rules

- Deterministic fixtures are permitted for Compose previews and isolated UI
  tests only. They never satisfy production acceptance.
- Emulator results are never reported as physical-device verification.
- The words "complete", "verified" and "production-ready" require the
  corresponding raw evidence to exist.

## Checklist

| # | Criterion | Evidence source |
| --- | --- | --- |
| 1 | Debug build passes | `assembleDebug` |
| 2 | Release build passes | `assembleRelease` |
| 3 | Unit tests pass | JUnit XML |
| 4 | Instrumentation tests pass | androidTest XML |
| 5 | Activity recreation preserves projected state | `ActivityScenario.recreate()` |
| 6 | Process restoration duplicates no commands or events | instrumentation |
| 7 | Compact/medium/expanded expose critical controls | instrumentation |
| 8 | Disconnect/reconnect resumes from last acknowledged event | instrumentation |
| 9 | Job board contains no execution controls | `ShellIntentTest` + review |
| 10 | Release contains no preview repository | `releaseDependencyAudit` |
| 11 | No network/Termux/remote-control/provider client initializes | audit + offline enforcement |
| 12 | Accessibility traversal reaches all topology nodes | instrumentation |
| 13 | SQLite unchanged during navigation, resize, pan, zoom, recreation, reconnect | `ShellIntentTest` + instrumentation |
| 14 | Vercel preview builds | console CI |
| 15 | Vercel pages show only real or explicitly unavailable data | review |
| 16 | Physical S26 verification recorded separately | manual gate |

## Current status

See `artifacts/verification/d0-verification.json` — generated from real
artifacts by `scripts/generate_d0_verification.py`, which has no code path that
can emit `PASS` without a result file.
