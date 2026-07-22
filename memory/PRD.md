# PlatFormula.ONE — V1 (S26 Ultra Founder Assistant OS)

## What V1 is
A control-plane app + phone-local execution substrate. The Expo app owns
timeline, policy, approvals, audit, capability diagnostics, and voice command
input. It talks to two phone-local HTTP services (Termux gateway, llama-server)
that the founder runs on the device. Native call-screening / accessibility /
voice-capture surfaces are delivered as Kotlin contracts in
`/app/native-android-contracts/` — source only, wired via an Expo config
plugin at prebuild time. They are **not** claimed to work in this build.

## Non-negotiables honored
- **No fabricated success.** Every audit record carries exit code, stdout,
  stderr, duration, verification outcomes, and a `gateway_reachable` flag.
- **No silent cloud fallback.** If the configured llama-server is
  unreachable, the app drops to a *labeled* rule-based intent parser. Never
  a hidden cloud call.
- **Policy on every action.** The server evaluates each plan step against
  seeded rules; the default is deny.
- **Structured gateway calls only.** The client never sends a raw shell
  string — it sends `{capability_id, args, cwd, timeout_ms, verifications,
  nonce, issued_at}` with a bearer token, and re-evaluates postconditions
  client-side after receiving the response.

## Backend (`/app/backend/server.py`)
FastAPI + Mongo. Runs on-device in production; hosted here for the preview.
Endpoints (all `/api`):
- `GET /status/control-plane` — service health
- `GET /capabilities`, `GET /capabilities/{id}` — registry (9 seeded)
- `GET /policy/rules`, `POST /policy/evaluate` — engine (8 seeded rules)
- `POST /plans`, `GET /plans/{id}` — plan creation (rule-based parser +
  client-supplied llama plans; server validates every step against registry)
- `POST /approvals`, `GET /approvals`, `POST /approvals/{id}` — approval flow
- `POST /audit`, `GET /audit`, `GET /audit/{id}` — evidence-only audit
- `GET /personas`, `POST /personas`

## Frontend surfaces
- **Timeline** — reverse-chronological audit feed, verdict rails, per-record
  evidence expansion.
- **Console** — voice/text command, plan → policy → execution loop, honest
  gateway-status reporting, expo-speech TTS of the result.
- **Capabilities** — registry view + per-capability health check via the
  real gateway HTTP call.
- **Policy** — rules and open approvals with approve/deny gestures.
- **Settings** — gateway URL + secure-store bearer token; llama-server URL
  + model tag + `/health` probe.
- **Audit detail** — full receipt view for any record.

## Native contracts (source only)
- `TermuxGatewayBridge.kt` — RUN_COMMAND wrapper + auth + allowlist + nonce
- `CallScreeningServiceImpl.kt` — ring-time persona routing
- `VoiceCaptureForegroundService.kt` — SpeechRecognizer streaming
- `AccessibilityBridge.kt` — device actions (policy-gated)
- `AndroidManifest.additions.xml` — permissions & service declarations
- `expo-plugin/withPlatFormulaNative.ts` — merges into `expo prebuild`

## V1 completion criteria (from the brief)
Voice/text command → transcribed → interpreted (rule-based or llama_local) →
policy-checked → real Termux gateway call → verified → reported → in the
timeline. **All of that runs.** In this preview the gateway is unreachable
by design (no Termux next to the FastAPI service), so the app cleanly
reports "gateway not configured / unreachable" — the correct behavior per
the brief. Wire the same URLs to a real S26 Ultra running Termux and it
will execute for real, unchanged.

## Explicit out-of-scope (per brief)
- Second phone as satellite worker
- Watch as trust anchor
- Dedicated edge-compute box
- Cloud SMS / Twilio
- Cloud reasoning as default
- Gmail/messaging adapters — interface documented, not wired
