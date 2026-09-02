# Frozen decision registry
Status values: frozen | proposed | superseded
New findings MUST open a Change Proposal. They MUST NOT edit these rows in place.

## FD-001 termux_direct
status: frozen
scope: architecture
statement: Termux gateway / termux_direct is the deterministic CLI executor. LLM output never becomes a raw shell line. ClosePaw termux_shell is not a replacement.
rejected: Tasker/Automate on the critical path; arbitrary shell from the model; collapsing CLI into the GUI agent.
approved: 2026-09-02

## FD-002 execution_order
status: frozen
scope: architecture
statement: native API → typed termux adapter → intent/deeplink → typed Accessibility → optional Shizuku virtual display → MagiskSU break-glass only.
approved: 2026-09-02

## FD-003 privilege
status: frozen
scope: capability
statement: Shizuku is production privilege. MagiskSU is human-gated break-glass. Zygisk/process injection is out. Device Owner is enrollment only.
approved: 2026-08-31

## FD-004 official_openclaw_android
status: frozen
scope: architecture
statement: Official OpenClaw Android is a companion node. Gateway stays off-phone for production. Voice Wake is foreground-only.
approved: 2026-09-02

## FD-005 phone_as_node
status: frozen
scope: deployment
statement: Local gateway allowed in lab on 127.0.0.1 only. Separate processes. No single god-APK.
approved: 2026-09-02

## FD-006 hitl
status: frozen
scope: workflow
statement: Constant human-in-the-loop. Incoming-call detection uses PHONE_STATE/RINGING, not microphone or ringtone audio.
approved: 2026-08-29

## FD-007 license
status: frozen
scope: architecture
statement: MIT/Apache may teardown-merge with attribution. AGPL/GPL stays out of this repo without a commercial license or clean-room rewrite.
approved: 2026-09-02
