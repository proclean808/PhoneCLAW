# Installing D0 on the Galaxy S26 Ultra

## Prerequisites

- Android SDK with platform 35 and build-tools
- JDK 17+ (the build toolchain targets 17; `:core` uses 21)
- USB debugging enabled on the device

## Build

```sh
cd apps/android-phoneclaw
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## Physical-device checks (the separately recorded gate)

These cannot be satisfied by an emulator. Record each result explicitly.

1. **DeX window resize** — attach a monitor, enter DeX, drag the PhoneCLAW
   window from narrow to wide. The layout must move compact → medium →
   expanded, and the connection status must never be clipped.
2. **Display detach/reattach** — disconnect the monitor while the app is open,
   reconnect it. The projection must rebuild to the same state.
3. **Activity recreation** — toggle dark mode or rotate. Selection is
   preserved; no job status changes.
4. **Process death** — with the app backgrounded, run
   `adb shell am kill one.platformula.phoneclaw`, then reopen it. State must
   reconstruct from the ledger with no duplicated events.
5. **Service disconnect** — `adb shell am force-stop` the process while bound;
   the shell must show DISCONNECTED with the last acknowledged event id, not a
   blank or stale-looking-live screen.
6. **Accessibility** — enable TalkBack and traverse the topology. Every node
   must be reachable.
7. **Ledger immutability** — capture `sha256sum` of the ledger database before
   and after navigating, resizing, panning and zooming. The digests must match.

Record the outcome in `artifacts/markers/physical_s26.txt` as `PASS` or `FAIL`.
Until that file exists the report reads `NOT_RUN`.
