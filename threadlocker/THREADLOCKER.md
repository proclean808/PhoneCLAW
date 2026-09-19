# ThreadLocker — contract

## Invariant

```
MODEL SESSION != WORK THREAD != EXECUTION CONTEXT != CANONICAL STATE
```

Four distinct, separately-identified layers. A work thread *references* model
sessions and execution contexts; it is never identified by one.

| layer | id prefix | what it is | what it is not |
|-------|-----------|------------|----------------|
| model session | `ms_` | one provider-side conversation (ChatGPT/Claude/local) | not the unit of work |
| work thread | `wt_` | the durable unit of work, spanning sessions and machines | not a chat log |
| execution context | `ec_` | one shell / CI run / device / sandbox the work ran in | not the work, not the state |
| canonical state | `cs_` | the agreed, hash-locked facts + artifact/source refs | not a transcript |

## Enforcement — `pla-threadlocker verify`, fail-closed

| code | condition |
|------|-----------|
| `SCHEMA_INVALID` | document fails `threadlocker.workthread/v1` |
| `INVARIANT_ID_COLLISION` | one identifier appears in more than one layer |
| `INVARIANT_LAYER_CONFLATION` | `work_thread_id` derived from / equal to a provider session or thread id |
| `DUPLICATE_MODEL_SESSION` / `DUPLICATE_EXECUTION_CONTEXT` | repeated id within a layer |
| `DANGLING_THREAD_REF` | `thread_ref` points outside `threads/` or at a missing file |
| `STATE_HASH_MISMATCH` | `lock.state_hash` != canonical hash of `layers.canonical_state` |
| `LOCKED_MUTATION` | write attempted against a locked work thread |
| `STATE_VERSION_REGRESSION` | recorded version lower than a previously persisted one |

`lock.state_hash` is `sha256(canonical_json(layers.canonical_state))`, so any
edit to state outside the CLI is detected on the next `verify`.
