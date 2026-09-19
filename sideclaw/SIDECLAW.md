# SideCLAW — contract

SideCLAW is the side-channel executor surface: work that a model session
*requests* but that must run in an execution context with its own identity and
its own audit trail.

## Binding rule

SideCLAW work binds to a ThreadLocker **work thread** (`wt_`) through an
**execution context** (`ec_`). It never binds to a model session (`ms_`) and it
never writes canonical state (`cs_`) directly — it emits evidence, and
`pla-threadlocker set-state` promotes evidence to canonical state.

```
model session (ms_)  --requests-->  work thread (wt_)
work thread (wt_)    --runs in -->  execution context (ec_)
execution context    --emits   -->  evidence/*.json
evidence             --promoted-->  canonical state (cs_)   [explicit, hash-locked]
```

## Evidence record

Every SideCLAW run writes `evidence/sideclaw/<run_id>.json` containing the
command, the execution context id, start/end timestamps, exit code, output
hashes, and the work thread it belongs to. Evidence is append-only; a rerun is
a new `run_id`.

## Current status

Contract only. No executor is wired in this MVP — `pla-status` reports SideCLAW
as `declared`, never as available.
