# PlatFormula.ONE

A phone-local assistant for a Galaxy S26 Ultra. An Expo app is the control
plane — avatar, timeline, policy, approvals, audit — and it drives two
processes running in Termux on the same phone: a **gateway** that executes
allowlisted capabilities as real subprocesses, and an optional **llama.cpp
server** that does the reasoning on-device.

Nothing calls a cloud model. Nothing claims an action succeeded without an
audit record holding the actual request and response that crossed the wire.

## Quick start

```bash
# 1. backend deps (the minimal set — this is what installs in Termux too)
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements-minimal.txt

# 2. boot the control plane + gateway; prints the gateway bearer token
./scripts/dev-up.sh

# 3. frontend
cp frontend/env.example frontend/.env      # point it at the control plane
cd frontend && yarn install && yarn web
```

Open the app, go to **Settings → Gateway**, paste the token `dev-up.sh`
printed, and set the gateway URL. The Assistant tab is the landing screen.

`./scripts/dev-up.sh --stop` shuts both services down.

## Architecture

```
  Assistant screen  ──▶  planner  ──▶  control plane  ──▶  policy engine
   (voice / text)          │            (FastAPI)              │
                           │                                   ▼
                           │                            approval hold
                           ▼                                   │
                    llama.cpp server                           ▼
                    (optional, local)                   Termux gateway
                                                       (real subprocess)
                                                                │
                                                                ▼
                                                          audit record
```

Every command takes the same path: transcript → plan → policy evaluation →
(approval, if the policy demands it) → gateway execution → audit. The
Assistant screen adds no execution path of its own, so anything the avatar
says it did has a receipt behind it.

### Storage

The control plane stores plans, approvals, audit records, capabilities,
policy rules and personas through `backend/store.py`, which picks a backend:

- **sqlite** (default) — stdlib `sqlite3`, zero extra packages. This is what
  runs on the phone; Termux has no MongoDB build for aarch64.
- **mongo** — used only when `MONGO_URL` is set, for server deployments.

Route code is identical either way.

### Reasoning tiers

- **RULES** (default) — a regex intent parser in `backend/server.py`. No model
  needed; covers the seeded capabilities. This is what a fresh phone runs.
- **LOCAL AI** — an on-device llama.cpp server via
  `scripts/run-llama-server.sh`. When its output is not a valid plan, the
  planner records that fact and drops back to the rule parser. It never falls
  back to a cloud model, because there is no cloud path in the code.

## What is verified, and what is not

Verified by running it, not by assertion:

- Control plane boots on sqlite with no MongoDB present, seeds 9
  capabilities / 8 policy rules / 3 personas, and survives restarts.
- Real gateway round-trip: `proc.uptime` returns genuine stdout with both
  postconditions passing.
- The approval path end-to-end from the Assistant screen: an `fs.write`
  command is held by policy, the owner approves, and the file appears on
  disk. Denying it runs nothing.
- 54 backend tests pass (`.venv/bin/python -m pytest backend/tests/`).

**Not verified here:** on-device llama inference. The sandbox this was built
in blocks model downloads, so the local-AI tier is wired and its failure
modes are handled, but no real completion has been observed. The
corresponding test skips with that reason rather than pretending. Run
`scripts/run-llama-server.sh` with a GGUF model to exercise it.

**Source-only:** the native Kotlin surfaces in `native-android-contracts/`
(call screening, accessibility, foreground voice capture, Termux
`RUN_COMMAND`). They compile into the app via `expo prebuild` with the config
plugin, and until that happens the app says so rather than implying it has
them — hands-free capture on native reports `unsupported` with the reason.
Speech-to-text does work in the web preview through the browser's
SpeechRecognition API; text-to-speech works everywhere.

## Layout

| Path | What it is |
| --- | --- |
| `backend/server.py` | Control plane: capabilities, policy, plans, approvals, audit, personas |
| `backend/store.py` | Pluggable document store (sqlite / mongo) |
| `termux-gateway-reference/gateway.py` | The gateway that runs in Termux — auth, allowlist, arg validation, nonce replay protection, postconditions |
| `frontend/app/(tabs)/avatar.tsx` | Assistant screen |
| `frontend/src/components/Avatar.tsx` | Avatar state instrument |
| `frontend/src/planner.ts` | Plan → policy → per-step execution → audit |
| `native-android-contracts/` | Kotlin sources + Expo config plugin (not compiled) |
| `scripts/` | `dev-up.sh`, `run-llama-server.sh` |

## Running on the S26

The phone runs the same two processes, and the app points at loopback
instead of a proxy:

```bash
pkg install python
pip install -r backend/requirements-minimal.txt
./scripts/dev-up.sh
```

Then set the gateway URL to `http://127.0.0.1:8788` and, if you are running a
model, the llama URL to `http://127.0.0.1:8081`. Same client code, same
protocol.
