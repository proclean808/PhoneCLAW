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

`dev-up.sh` prints two tokens; paste both into **Settings**:

| Token | Where | What it gates |
| --- | --- | --- |
| owner token | Control plane | Approvals and the audit trail |
| gateway token | Termux gateway | Command execution |

They are separate on purpose. Loopback is not a security boundary: another
app, or any process in Termux, can reach the control plane directly, and
releasing a held approval has to require proof you are the owner. Only
`/api/health` and `/api/status/control-plane` answer without it, so the app
can show the service is up before you have finished setup.

The Assistant tab is the landing screen.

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

### Skills memory

A *skill* is a durable piece of knowledge — how the owner wants something
done, a fact about their setup, a procedure that worked. Skills are versioned
(every content change snapshots a revision) and sync to a shared folder in the
[Agent Skills](https://agentskills.io/specification) format — `SKILL.md` with
YAML frontmatter, the same format Claude Code, Codex CLI, OpenCode and other
agents read:

```markdown
---
name: deploy-checklist
description: How the owner wants releases done, including the audit check.
title: Deploy checklist
tags: [ops]
source_agent: claude
revision: 2
---

1. run tests
2. verify the audit trail
3. push
```

`name` and `description` are the standard's fields; the rest are ours, and
readers ignore what they don't recognise. `description` is not decoration —
it is what an agent matches on to decide whether to load a skill at all, and
this app ranks on it the same way.

That format is the interop contract. Any agent, editor, or human can add or
edit a file in the folder; the next sync picks it up, attributes it to
whatever wrote it, and the assistant reasons from it. Editing a body without
touching the header is expected and handled — the body is treated as the
truth and the revision advances.

Skills live at `<name>/SKILL.md`. Flat `<name>.md` files from before the
standard was adopted are still read, and updated where they sit.

#### Teaching it

Memory evolves by being told, not only by hand-editing files:

```
"remember that the staging box is flaky on Mondays"
"from now on always run the tests before pushing"
"forget the old deploy checklist"
```

A second fact about a subject it already knows appends to that skill and
bumps the revision rather than forking a near-duplicate. Forgetting archives
rather than deletes — memory that turned out to be wrong is still part of how
the understanding got here. These run through planning, policy and audit like
any other capability, but are executed by the control plane rather than the
gateway, because they write to the skills store rather than to a shell.

Relevant skills are selected per command (term overlap, capped to a character
budget so a small on-device model's context is not swamped) and injected into
the planner prompt as authoritative. Which skills were used, and why, is
recorded in the reasoning audit record. Memory never grants capabilities —
the gateway allowlist remains the hard boundary.

```bash
curl -X POST localhost:8001/api/memory/sync -H 'content-type: application/json' -d '{}'
```

**Conflicts are never auto-resolved.** If both sides changed the same skill at
the same revision, the sync reports the conflict and modifies neither side.
Pass `{"conflict_policy": "prefer_local"}` or `"prefer_remote"` when you have
actually decided. `{"dry_run": true}` shows what would happen.

#### Where the folder lives

Set `PF1_MEMORY_LOCAL_DIR` to a directory something already replicates. There
is no API client, no OAuth token, and no scope granting access to anything
beyond that folder — the replicator is the transport and this code never talks
to it.

```
macOS    ~/Library/CloudStorage/GoogleDrive-you@gmail.com/My Drive/PlatFormula Memory
Windows  G:\My Drive\PlatFormula Memory
S26      ~/storage/shared/PlatFormulaMemory   (see below)
```

`GET /api/memory/status` lists replicated folders it can find, so you don't
have to hunt for the exact path. Nothing is auto-selected — silently writing
memory into a folder you didn't choose would be worse than setting one
variable.

**On the phone, Drive Desktop is not an option** — it is a desktop product,
and the Android Drive app does not replicate a folder to local storage.
Use Syncthing, rclone, or FolderSync against a Termux path instead. The
engine does not care which; it only sees a directory.

#### Sharing a directory with a sync client

A background replicator is writing to the same folder, which drives three
behaviours:

- **Writes are atomic** — temp file then rename, so the sync client never
  uploads a half-written skill.
- **Conflict copies are detected, never parsed.** Drive Desktop and Syncthing
  don't merge; they leave a second file (`deploy-checklist (1).md`,
  `...sync-conflict-20260802....md`). Parsing those would fork memory under a
  mangled slug, so they are excluded from the sync and reported in
  `conflict_files` for you to resolve.
- **Nothing is ever deleted.** A skill missing from the folder is treated as
  "not synced yet", never as a deletion — the two are indistinguishable from
  here, and Drive has lost files before.

### Voice input

Speech-to-text runs **on-device**. That is not a preference, it is the whole
premise: Android's `SpeechRecognizer` is documented as likely to stream audio
to remote servers, and the default engine on most phones is Google's. Wiring
that up naively would give the project working voice input while quietly
breaking the one promise it is built on.

So capture requests `requiresOnDeviceRecognition`, which maps to
`createOnDeviceSpeechRecognizer()` on Android 13+ and **refuses rather than
silently falling back to the network**. The Assistant screen states which
mode is active on every render; audio leaving the device is never allowed to
be invisible.

On-device recognition needs a language model installed once — the screen
offers that as an explicit button, because otherwise the first capture fails
for a reason that looks like a bug.

Building it:

```bash
cd frontend
npx expo prebuild --platform android   # generates android/ from app.json
npx expo run:android                   # needs the Android SDK
```

`android/` and `ios/` are gitignored on purpose. They are derived from
app.json and the config plugins, so prebuild regenerates them; committing
them invites a hand-edited manifest that drifts from the declared config.

The web preview uses the browser's `SpeechRecognition` API instead. Chrome's
implementation is cloud-backed, so the same warning shows there — accurately.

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
- Skills memory round-trips through a shared folder: a file written by
  another agent is picked up and attributed to it, a hand-edit to a file body
  advances the revision and pulls in, and identical content syncs as a no-op.
- 119 backend tests pass (`.venv/bin/python -m pytest backend/tests/`).

**Not verified here:**

- *On-device llama inference.* The sandbox this was built in blocks model
  downloads, so the local-AI tier is wired and its failure modes are handled,
  but no real completion has been observed. The corresponding test skips with
  that reason rather than pretending. Run `scripts/run-llama-server.sh` with a
  GGUF model to exercise it.
- *Sync against a real replicator.* The engine is fully exercised against a
  plain directory, including atomic writes and conflict-copy handling, but it
  has not been run with Drive Desktop or Syncthing actually watching the
  folder. The failure modes it guards against are documented ones, not
  observed ones.

**Source-only:** the remaining native Kotlin surfaces in
`native-android-contracts/` (call screening, accessibility, Termux
`RUN_COMMAND`). Two of those describe things a sideloaded app cannot do —
see the note on call audio below.

**Verified for voice, and what wasn't:** `expo prebuild --platform android`
runs cleanly and the generated `AndroidManifest.xml` contains `RECORD_AUDIO`
and the `android.speech.RecognitionService` package-visibility query that
Android 11+ requires — both confirmed by reading the generated file. No APK
was compiled and no transcription was observed, because this environment has
no Android SDK. The on-device path needs a real device to confirm.

## Deploying the web UI to Vercel

`vercel.json` builds the Expo web export and serves it as a static SPA with a
catch-all rewrite so `/settings` and `/avatar` deep-link correctly.

```bash
npx vercel link
npx vercel env add EXPO_PUBLIC_BACKEND_URL   # baked in at build time
npx vercel --prod
```

**Be clear about what this gives you.** Vercel hosts the interface. It cannot
host the working system, for two reasons that are structural rather than
configuration problems:

- **The gateway is on the phone.** It binds `127.0.0.1:8788` and is only
  reachable from that device. A page served over HTTPS from Vercel cannot
  reach it — browsers block HTTPS→loopback-HTTP as mixed content, and the
  address means nothing off-device anyway. Exposing it publicly is exactly
  what the `net.expose` policy denies by default.
- **The control plane needs durable disk.** On Vercel's serverless runtime the
  filesystem is ephemeral, so the sqlite store holding audit records,
  approvals, and skills memory would reset between invocations. An audit trail
  that vanishes is worse than none.

So a Vercel deploy is useful for showing the interface, and for driving a
control plane you host somewhere with real disk. The full loop — a spoken
command reaching a real subprocess — runs on the phone, where the app, the
control plane, and the gateway all sit on the same loopback interface.

## Layout

| Path | What it is |
| --- | --- |
| `backend/server.py` | Control plane: capabilities, policy, plans, approvals, audit, personas |
| `backend/store.py` | Pluggable document store (sqlite / mongo) |
| `backend/skills.py` | Skills memory model + Markdown/front-matter interop format |
| `backend/memory_sync.py` | Sync engine over a replicated folder (atomic writes, conflict-copy detection) |
| `frontend/src/memory.ts` | Selects which skills go in front of the model |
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
