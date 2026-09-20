# Akasha Studio Build Specification

## Product objective

Deliver a mobile-first Human Design studio combining chart intake, a bodygraph-oriented interface, practical reading, Decision Lab, journal, and a live Akasha voice guide.

## Current source status

- `public/index.html` is the complete Grok-enhanced studio, installed atomically from the supplied standalone source. It replaced the earlier Poe-runtime baseline; no `<head>` or CSS was reconstructed from transcript excerpts.
- `reference/` preserves prior user materials without making them canonical runtime code.
- The Poe runtime is gone. Voice is xAI Realtime Voice behind a same-origin token broker.

## Required xAI integration

- Frontend endpoint: `POST /api/voice-session`.
- Broker upstream: `POST https://api.x.ai/v1/realtime/client_secrets`.
- Realtime model: `grok-voice-latest`.
- WebSocket authentication uses the short-lived client secret, never `XAI_API_KEY`.
- Add production abuse controls before public launch: rate limiting, verified session or signed nonce, origin policy, telemetry without audio retention, and cost alarms.

## Truth boundaries

- Self-reported chart data is labeled verified/self-reported.
- Browser-calculated data is labeled approximate/orientation.
- Production chart calculation should use a validated ephemeris-backed provider and test fixtures.
- A successful WebSocket connection is not evidence that a tool action succeeded; tool output and UI postcondition must agree.

## Implementation status

Done:

1. Complete Grok HTML installed as `public/index.html`.
2. JS syntax and DOM selectors validated; the page's script parses and every
   selector it touches resolves against its own markup.
3. Broker failure states covered by unit tests: 403 origin, 405 method, 429
   (local and upstream), 401/403 upstream, 5xx, timeout, malformed body,
   tokenless body, unconfigured server.
4. Per-instance request rate limiting.

Outstanding, in order:

1. **Distributed rate limiting and authenticated session binding.** The current
   limiter is in instance memory, so on Vercel it is per-warm-instance rather
   than global. Move it to shared storage and add a signed nonce before public
   launch.
2. Playwright smoke coverage for local mode, chart generation, journal export,
   and voice error recovery.
3. Ephemeris-backed chart provider with test fixtures, replacing the
   mean-longitude approximation.
4. Telemetry without audio retention, plus cost alarms on the xAI key.
5. Deploy preview, set `XAI_API_KEY`, run smoke tests, then decide production
   promotion.

Mobile layout and microphone initiation remain explicit user actions: the mic
is requested only inside the Connect click handler, never on page load.
