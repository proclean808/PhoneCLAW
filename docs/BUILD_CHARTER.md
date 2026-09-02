# PhoneCLAW / BotCast Android node — BUILD CHARTER
Cut: 2026-09-02. Research thread closed. This file is the constitution for build mode.

Home repo: https://github.com/proclean808/PhoneCLAW (private)
Companion lab UI: https://github.com/proclean808/open-volo-v2 (private)

## Product in one sentence

A private, owner-enrolled Android workcell node: no device, credential, model, or action is usable until granted; every material job returns a signed receipt; human stays in the loop.

Not: a generic agent builder, MDM product, GPU marketplace, or another OpenClaw APK.

## What already exists in THIS repo (do not rebuild)

- Expo control plane: timeline, console, capabilities, policy, approvals, personas, audit
- FastAPI backend + control-plane / roundtrip tests
- `termux-gateway-reference/gateway.py` — allowlisted `/exec`, bearer, nonce, postconditions
- `frontend/src/api/termuxGateway.ts` + `planner.ts`
- Native contracts (SOURCE ONLY): TermuxGatewayBridge, CallScreening, VoiceCaptureForegroundService, AccessibilityBridge
- Incoming-call path uses telephony state, not mic/ringtone audio

First build job is to compile and prove those contracts on S25/S26, not to start a new app.

## Frozen decisions (machine-enforce; do not chat-mutate)

See docs/DECISIONS.md. Summary:
- FD-001 termux_direct is the CLI executor
- FD-002 execution order: native API → termux → intent → a11y → Shizuku → Magisk break-glass
- FD-003 Shizuku production; Zygisk off the bus
- FD-004 official OpenClaw Android is a companion, not on-device gateway; Voice Wake is foreground-only
- FD-005 local gateway lab-only on 127.0.0.1; no god-APK
- FD-006 human in the loop
- FD-007 MIT/Apache teardown only; AGPL/GPL stays out

## Layer map

VOICE CLIENT     kangarooking/mobileclaw (ingress)
GATEWAY          official OC off-phone OR 8crsk loopback (lab)
COUNCIL/LATTICE  this repo + BotCast (proprietary)
CLI              termux_direct FROZEN
NATIVE           this repo Kotlin contracts
GUI LAST-MILE    imoonkey/closepaw (lab)
RECEIPT          harden existing audit records

## Acceptance test

Grant live + policy allows → job runs → signed receipt.
Grant revoked → same job fails closed.

## This week

1. Prove Termux /health + one allowlisted /exec from the Expo console on S26.
2. expo prebuild + compile native-android-contracts.
3. Split borrowed tool catalogs into separately granted capabilities.
4. ClosePaw and 8crsk as lab spikes only.
5. Grant + Receipt types against existing audit.

Do not write a visual builder, Gemma shard, marketplace, Mobilerun-on-the-node, or a second MDM.
