# Akasha Human Design Studio

A mobile-first Human Design studio with a live Grok voice guide. The front end
is one static HTML file; the only server-side code is the voice token broker.

- **Chart** — bodygraph, plus either a self-reported chart or an approximate
  one calculated from birth details.
- **Types** — the five types, their strategy and tone.
- **Decision lab** — a timed 60-second body check on a low-stakes choice.
- **Journal** — local entries, exportable as Markdown.
- **Voice dock** — talk to Akasha; the agent drives the studio through tools
  (`set_chart`, `calculate_chart`, `open_view`, `highlight_center`,
  `start_timer`, `journal_add`).

Everything except voice works offline. With voice off, the dock falls back to
local answers about the current chart.

## Start

```bash
cp .env.example .env.local
npm install
npm run dev
```

Set `XAI_API_KEY` in `.env.local` for voice. Never place it in `public/`.

## Verify

```bash
npm test
npm run check
```

The tests stub the xAI upstream, so they need no key and no network.

## How voice is authenticated

The browser never holds a permanent credential. `api/voice-session.js`
exchanges the server-held `XAI_API_KEY` for a short-lived ephemeral client
secret (xAI's `POST /v1/realtime/client_secrets`) and returns only that
secret. The page then opens
`wss://api.x.ai/v1/realtime?model=grok-voice-latest` using it as the
`xai-client-secret.<value>` WebSocket subprotocol.

| | |
|---|---|
| Method other than POST | `405` |
| Disallowed origin | `403` (same-origin by default; override with `ALLOWED_ORIGINS`) |
| Requested TTL | clamped to 60–600s, default 300s |
| Per-caller mints | 12 per 60s, then `429` |
| No `XAI_API_KEY` | `503 voice_unavailable` |
| xAI unreachable, refusing, or malformed | `502`; upstream text is logged, never echoed |
| Reply without a secret | `502` — never a fabricated token |

The response is `{value, expires_at}` only, not a passthrough of the upstream
body.

**The rate limiter lives in instance memory.** On Vercel that makes it
per-warm-instance, not a global quota — a speed bump against a single client's
burst, not real abuse protection. Moving it to shared storage with signed
session binding is the first outstanding item in `docs/BUILD_SPEC.md`.

Tunable: `ALLOWED_ORIGINS`, `XAI_BROKER_RATE_LIMIT`,
`XAI_BROKER_RATE_WINDOW_MS`, `XAI_BROKER_TIMEOUT_MS`, `XAI_CLIENT_SECRETS_URL`.

## Chart calculation is approximate

The "Calculate from birth" mode uses mean orbital longitudes. Sun, Earth and
Moon land close; the outer planets can be several gates off, which can change
the derived type and authority. The UI labels these charts *Calculated ·
approximate* for that reason — they are orientation, not an ephemeris-grade
reading. Charts entered by hand are labelled *Verified · self-reported* and
used as given.

Human Design is framed throughout as a set of experiments to run, not as fact —
including in the voice agent's instructions, which also bar medical, financial
and legal claims.

## Builder entrypoint

Read `CLAUDE.md`, then `docs/BUILD_SPEC.md`, before making changes.
