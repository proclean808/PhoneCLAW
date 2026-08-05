# PlatFormula.ONE — V1 (S26 Ultra Founder Assistant OS)

> **Extended by [ADR 0001 — Multi-Chat Command Hub](../adrs/0001-multi-chat-command-hub.md)
> (2026-08-05, amended).** The command hub extends this architecture rather than
> replacing it. This document's execution policy is unchanged: local planning
> remains the default, remote models are reached only by explicit routing, and no
> provider may silently substitute for another. Knox/StrongBox remains a V1.1
> deliverable. **One thing here is superseded:** the mobile client moves to a
> native Kotlin/Jetpack Compose application, so the Expo/React Native path and
> the `expo prebuild` integration route for the Kotlin contracts below are
> retired. See the ADR's "Relationship to V1".

## What V1 is
A control-plane app + phone-local execution substrate. The Expo app owns
timeline, policy, approvals, audit, capability diagnostics, personas, and
voice command input. It talks to two phone-local HTTP services: a Termux
gateway (real subprocess execution) and a llama.cpp server (real on-device
reasoning). The native call-screening / accessibility / mic-capture surfaces
are delivered as compiled-ready Kotlin contracts under
`/app/native-android-contracts/` (source, not compiled — clearly labeled).

## Round-trip proven inside this preview

Both HTTP round-trips required by the "wire it up" completion bar have been
exercised end-to-end against a running reference gateway and a running
`llama.cpp` server co-hosted in this container:

- **Reference Termux gateway** — `/app/termux-gateway-reference/gateway.py`.
  A complete Python HTTP server implementing `/health` and `/exec` with
  bearer-token auth (SHA-256 constant-time compare), capability allowlist,
  argument type + shell-metachar validation, nonce replay protection,
  per-request timeout, byte-capped stdout/stderr, and typed postcondition
  evaluation (`exit_code_zero`, `stdout_regex`, `file_exists`, `http_ok`,
  `path_glob`). Runs on `127.0.0.1:8788` here. This is the exact program
  the founder installs on the S26 (`pkg install python && python gateway.py`).
- **llama.cpp server** — TinyLlama-1.1B-Chat-Q4_K_M (~640MB) served by
  `llama-cpp-python`'s OpenAI-compatible endpoint on `127.0.0.1:8081`.
- **Preview-only backend proxies** — `/api/gateway/*` and `/api/llama/*`
  forward transparently to the two local processes so the app (running in
  a browser at a public HTTPS URL) can reach them. The gateway's own auth
  is still enforced; the proxy carries the bearer header through verbatim
  and does not authenticate anything itself.

Observed proofs (screenshots retained in `/tmp/pf1_*.png`):

1. **Gateway round-trip audit** — capability `proc.uptime`, exit_code=0,
   verifications `exit_code_zero` and `stdout_regex(load average)` both
   passed, real stdout `"05:46:47 up 2:11 ... load average: 0.94, 0.50, 0.45"`,
   gateway_url `https://<sub>/api/gateway`, request payload stored with
   `auth_token: "redacted:sha256:61a9b538"` (proving a real token was on the
   wire; the hash prefix is stable across a session).
2. **llama reasoning audit** — 1448ms real inference on TinyLlama-1.1B,
   response contained a JSON plan (`intent: "hello"`, 1 step), full request
   body (system prompt + capability catalog + user transcript) and response
   body persisted in the audit record tagged `reasoning · llama_local`. When
   the model's output does NOT parse as a valid plan, the planner records
   that fact ("model output did not contain a valid plan JSON") and drops
   to the labeled `rule_based` parser — never a cloud fallback.
3. **Multi-step executor** — the planner iterates all `plan.steps`,
   records one audit record per step, halts on the first `failed`, and
   marks unattempted steps `skipped`.

## What is still "wiring in place, endpoint not yet verified on device"

- The **native Kotlin contracts** (call screening, accessibility, voice
  capture foreground service, Termux `RUN_COMMAND` intent) are source-only.
  To make them live, the S26 owner runs `expo prebuild` with the config
  plugin at `/app/native-android-contracts/expo-plugin/withPlatFormulaNative.ts`,
  produces a dev-build, grants the accessibility service and registers
  `CallScreeningServiceImpl` in Android settings. Until that ships, the app
  is honest about it — the Console explicitly notes "Hands-free capture
  needs the native VoiceCaptureService."
- On a real S26, replace the two proxy URLs with `http://127.0.0.1:8788`
  (gateway) and `http://127.0.0.1:8080` (llama-server). Same client code,
  same protocol, no changes.

## Backend (`/app/backend/server.py`)
FastAPI + Mongo. Endpoints (all `/api`):
- `GET /status/control-plane` — service health
- `GET /capabilities`, `GET /capabilities/{id}` — registry (9 seeded)
- `GET /policy/rules`, `POST /policy/evaluate`
- `POST /plans`, `GET /plans/{id}` — plan creation validates each step
- `POST /approvals`, `GET /approvals`, `POST /approvals/{id}`
- `POST /audit`, `GET /audit`, `GET /audit/{id}` — evidence includes
  `gateway_url`, `request_payload` (auth token redacted), `response_payload`
- `GET /personas`, `POST /personas`, `PATCH /personas/{id}`, `DELETE /personas/{id}`
- **Preview proxies** — `/api/gateway/*`, `/api/llama/*` (transparent, no
  auth enforcement; auth stays on the gateway)

## Frontend surfaces
- **Timeline** — reverse-chron audit feed, verdict rails, per-record
  evidence expansion including request/response payloads.
- **Console** — voice/text command → multi-step plan → policy → per-step
  gateway calls → speak the final message. Shows every step's audit link.
- **Capabilities** — registry view + per-cap health probe via the real gateway.
- **Policy** — rules + open approvals with approve/deny (audit-recorded).
- **Settings** — gateway URL + secure-store bearer token; llama URL + model +
  `/health` probe; a "USE PREVIEW REFERENCE" preset that fills the fields
  with the container-proxy URLs and the reference token (not a bypass —
  the gateway's bearer auth remains enforced against that token).
- **Personas editor** (`/personas`) — full CRUD for the persona registry.
- **Audit detail** — the whole receipt: verdict, evidence with `gateway_url`,
  raw request payload (auth token redacted), raw response payload, and (for
  reasoning records) the full llama transaction.

## Native contracts (source only)
- `TermuxGatewayBridge.kt` — RUN_COMMAND wrapper + auth + allowlist + nonce
- `CallScreeningServiceImpl.kt` — ring-time persona routing
- `VoiceCaptureForegroundService.kt` — SpeechRecognizer streaming
- `AccessibilityBridge.kt` — device actions (policy-gated)
- `AndroidManifest.additions.xml`
- `expo-plugin/withPlatFormulaNative.ts`

## Explicit out-of-scope (per brief)
Second phone as satellite; watch as trust anchor; edge-compute box; cloud
SMS / Twilio; cloud reasoning as default (opt-in path deliberately unwired);
Gmail/messaging adapters (interface documented, not wired).
