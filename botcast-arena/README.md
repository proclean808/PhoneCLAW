# BotCast Arena — portable evidence build

A multi-model comparison arena that shows **raw model responses and only the
telemetry something actually measured**. Originally a Poe Canvas app bound to
`window.Poe`; this build keeps the same evidence contract but runs unchanged on
**Manus AI, Emergent, Lovable, GenSpark, Poe Canvas, and any static host**.

```
botcast-arena/
├── index.html            single-file app · no external script, style, font or image
├── server/
│   ├── relay.mjs         zero-dependency Node relay (key stays server-side)
│   ├── smoke.mjs         relay contract test — fake upstream, no key needed
│   ├── package.json      npm start / npm run smoke
│   ├── Dockerfile        for hosts that deploy from a container
│   └── .env.example      relay configuration
├── tests/ui-smoke.mjs    headless-Chromium test of the page itself
├── DEPLOY.md             per-platform build → deploy → publish
└── PROMPTS.md            paste-ready build prompts for the agent builders
```

The Emergent path additionally uses `../backend/arena_relay.py`, a FastAPI
router with the same contract, mounted by `../backend/server.py` only when
`ARENA_RELAY_ENABLED` is set.

## What changed from the Poe-only build

| Poe Canvas build | This build |
| --- | --- |
| Hard dependency on `window.Poe`; dead everywhere else | Four transports behind one interface; Poe is one of them |
| `ERR_POE_RUNTIME_UNAVAILABLE` and nothing runs | Auto-detects Poe → relay → direct → offline, and says which one is live |
| Token counts always `UNAVAILABLE` | Still `UNAVAILABLE` unless the transport *reports* them; then they carry a `tokenSource` |
| Nothing to run without a Poe account | Offline transport exercises the whole pipeline with output labelled `SIMULATED` |
| No deployment story | Deploy panel in-app, `DEPLOY.md`, `PROMPTS.md`, relay + Dockerfile |
| Audit self-matched its own source | Audit reads rendered text, plus checks for external deps, secret storage, simulation labelling |
| `botcast.poe.trace.v1` | `botcast.arena.trace.v2` — adds transport, host, simulated, token source |

## Transports

| id | Use where | Key handling | Provider usage |
| --- | --- | --- | --- |
| `poe` | Poe Canvas | host-managed | not exposed by the embed API |
| `relay` | anything published | **server-side only** | forwarded when the upstream returns it |
| `direct` | private/local endpoints | in page memory, never stored or exported | forwarded when the endpoint returns it |
| `offline` | first boot, CI, demos | none | n/a — output is `SIMULATED` |

Auto-detection order: `poe` → `relay` → `direct` → `offline`. Override in the UI
or by URL: `?transport=relay&relay=https://your-relay.example.com`.

## Relay contract

Both relay implementations (Node and FastAPI) speak exactly this:

```
GET  /api/arena/health
  -> { ok, service:"botcast-arena-relay", version, streaming, upstreamConfigured,
       upstreamBaseUrl, models:[], reports:{...} }

POST /api/arena/chat
  <- { model, messages:[{role,content}], stream:true, runId?, branchId? }
  -> text/event-stream
     data: {"type":"delta","text":"..."}
     data: {"type":"done","usage":{...}|null,"model":"...",
            "finishReason":"stop","upstreamMs":1234}
     data: {"type":"error","code":"ERR_...","message":"..."}
```

Upstream is any OpenAI-compatible `/chat/completions` endpoint — OpenAI,
OpenRouter, Together, vLLM, Ollama, LM Studio, or your own gateway.

## Evidence rules

1. **Measured or absent.** Client wall time, TTFB and character counts are
   measured by the page. Token counts appear only when a transport reports a
   usage block, and then carry `tokenSource: "provider-reported via transport"`.
   Everything else stays `UNAVAILABLE`.
2. **`upstreamMs` is not compute time.** The relay reports its own wall time
   around the upstream call, labelled as such in the frame, the table and the
   receipt.
3. **Never inferred.** `internalToolCalls`, `modelFanOut` and
   `providerComputeMs` are `UNAVAILABLE` on every transport, because no
   supported upstream exposes them.
4. **Simulation is loud.** Offline branches say `SIMULATED` in the response
   body, the badge, the trace row and the exported receipt.
5. **Failure is loud.** A failed branch records the error code (including
   upstream HTTP status); it never falls back to generated text.
6. **No model is asked about its own telemetry.** The system prompt forbids it.
7. **Identifiers are never guessed.** A Hugging Face checkpoint id is not a Poe
   handle; the UI refuses to treat one as the other.

## Running the tests

```bash
cd server && npm run smoke          # relay contract, fake upstream, no key
NODE_PATH=$(npm root -g) node tests/ui-smoke.mjs   # page in headless Chromium
```

`ui-smoke.mjs` covers: an offline run completing and labelling itself, the
control audit passing, an unconfigured relay failing with its 503 visible in the
receipt, and a working relay carrying provider token counts into the trace
table. Both suites pass with no provider account and no key.

## Local development

```bash
cd server
UPSTREAM_API_KEY=sk-... node relay.mjs      # http://localhost:8787
```

The relay serves `index.html` at `/`, so one process gives you the page and the
API on the same origin — no CORS configuration needed.
