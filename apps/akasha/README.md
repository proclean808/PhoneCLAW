# Akasha — Human Design Studio

A single-page Human Design studio with a live Grok voice agent. One HTML file,
no build step, no dependencies.

- **Chart** — bodygraph, plus either a self-reported chart or an approximate
  one calculated from birth details.
- **Types** — the five types, their strategy and tone.
- **Decision lab** — a timed 60-second body check on a low-stakes choice.
- **Journal** — local entries, exportable as Markdown.
- **Voice dock** — talk to Akasha; the agent drives the studio through tools
  (`set_chart`, `calculate_chart`, `open_view`, `highlight_center`,
  `start_timer`, `journal_add`).

Everything except voice works offline. With voice off, the dock falls back to
local canned answers about the current chart.

## Running it

The page fetches its voice credential from `/api/voice-session` on its own
origin, so serve it from the backend rather than opening the file directly:

```bash
cd backend
uvicorn server:app --reload --port 8001
# http://127.0.0.1:8001/akasha/
```

Opening `index.html` off the filesystem still gives you the full studio —
only the Connect button will fail, with a message saying the broker is
unreachable.

## Voice setup

Voice needs an xAI API key **on the server**:

```
# backend/.env
XAI_API_KEY=xai-...
```

`backend/voice_broker.py` exchanges that permanent key for a short-lived
ephemeral client secret (xAI's `POST /v1/realtime/client_secrets`) and returns
only the secret to the browser. The permanent key never reaches the page. The
browser then opens `wss://api.x.ai/v1/realtime?model=grok-voice-latest` using
the secret as the `xai-client-secret.<value>` WebSocket subprotocol.

Broker behaviour worth knowing:

| | |
|---|---|
| Requested TTL | clamped to 60–600s (default 300s) |
| Per-IP mints | 12 per 60s, then `429` |
| No `XAI_API_KEY` | `503` with a message naming the missing variable |
| xAI unreachable or refusing | `502`; upstream error text is logged, not echoed |
| Token missing from xAI's reply | `502` — never a fabricated token |

`GET /api/voice-session/status` reports whether voice is configured, without
revealing anything about the key.

Both limits are tunable by environment variable: `XAI_BROKER_RATE_LIMIT`,
`XAI_BROKER_RATE_WINDOW_S`, `XAI_BROKER_TIMEOUT_S`, `XAI_CLIENT_SECRETS_URL`.

## Chart calculation is approximate

The "Calculate from birth" mode uses mean orbital longitudes. Sun, Earth and
Moon land close; the outer planets can be several gates off, which can change
the derived type and authority. The UI labels these charts *Calculated ·
approximate* for that reason. Treat them as orientation and confirm against a
full ephemeris chart. Charts entered by hand are labelled *Verified ·
self-reported* and are used as given.

Human Design is framed throughout as a set of experiments to run, not as
fact — including in the voice agent's instructions, which also bar medical,
financial and legal claims.

## Tests

```bash
cd backend && python -m pytest tests/test_voice_broker.py -q
```

These stub the xAI upstream, so they need no key and no network.
