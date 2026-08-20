# Paste-ready build prompts

Each prompt below is self-contained: it tells the builder what to produce, what
the contract is, and — importantly — what it must **not** invent. Paste one into
the platform named, then follow the matching section of `DEPLOY.md`.

If you already have `index.html`, you usually do not need these: uploading the
file is faster and exact. Use a prompt when you want the platform's agent to
wrap the Arena in its own project structure, or to build the relay for you.

---

## Manus AI

```
Deploy a static single-page app and a small Node service from the files I am providing.

Files:
- index.html       — the complete app. Do not modify, minify, reformat, or split it.
                     It has no external dependencies and must stay that way.
- server/relay.mjs — a zero-dependency Node 18+ HTTP service. No npm install needed.

Do this:
1. Publish index.html as a static website and give me the public URL.
2. Run `node server/relay.mjs` as a long-running service with these environment
   variables, and expose its port publicly:
     UPSTREAM_BASE_URL=https://api.openai.com/v1
     UPSTREAM_API_KEY=<the key I give you — never print it, never put it in the page>
     CORS_ORIGIN=<the static site origin from step 1>
3. Verify with: curl <relay-url>/api/arena/health
   It must return ok:true and upstreamConfigured:true. Show me the output.
4. Give me the final URL in this form:
     <static-site-url>/?transport=relay&relay=<relay-url>

Constraints:
- The API key must exist only in the service environment. It must never appear in
  index.html, in a query string, or in any log line.
- Do not add analytics, CDN scripts, fonts, or a build step to index.html.
- If a step fails, tell me the exact error. Do not substitute a mock or a
  placeholder response.
```

---

## Emergent

```
This repo has a FastAPI backend at backend/server.py and an Expo frontend.

Add the BotCast Arena relay to the deployed backend:
1. backend/arena_relay.py already exists — an APIRouter exposing
   GET /api/arena/health and POST /api/arena/chat (SSE). Do not rewrite it.
2. backend/server.py already includes it when ARENA_RELAY_ENABLED is truthy.
   Verify that wiring is intact after any change you make.
3. Set these backend environment variables in the deployment:
     ARENA_RELAY_ENABLED=true
     ARENA_UPSTREAM_BASE_URL=https://api.openai.com/v1
     ARENA_UPSTREAM_API_KEY=<key>
4. Restart the backend and verify:
     curl "$EXPO_PUBLIC_BACKEND_URL/api/arena/health"
   Report the actual JSON you get back.
5. Serve botcast-arena/index.html as a static asset of the web build and tell me
   its URL.

Constraints:
- Do not change any existing /api route, model, or seed behaviour.
- Do not add dependencies: arena_relay.py uses requests, which is already in
  backend/requirements.txt.
- The key belongs in the environment only.
- Report test results verbatim, including failures. Do not describe a step as
  done unless you ran it.
```

---

## Lovable

```
Create a project that hosts the BotCast Arena multi-model comparison page and a
relay function for it.

Part 1 — the page:
Add the file I provide as public/arena.html, byte for byte. It is a complete
self-contained app with no external dependencies; do not convert it to React, do
not split it into components, do not add a bundler step to it.

Part 2 — the relay (needs the backend enabled):
Create an edge function named arena-chat that implements exactly this contract:

  GET  /api/arena/health
    -> {"ok":true,"service":"botcast-arena-relay","version":"1.0.0",
        "streaming":true,"upstreamConfigured":true,"models":[],
        "reports":{"usage":"forwarded verbatim from upstream when present, else null",
                   "upstreamMs":"relay-measured wall time, not provider compute time",
                   "internalToolCalls":"UNAVAILABLE","modelFanOut":"UNAVAILABLE"}}

  POST /api/arena/chat
    body: {"model":"...","messages":[{"role":"system|user|assistant","content":"..."}],"stream":true}
    response: text/event-stream with these frames, one per SSE event:
      data: {"type":"delta","text":"<token text>"}
      data: {"type":"done","usage":<upstream usage object or null>,"model":"...",
             "finishReason":"stop","upstreamMs":<integer>}
      data: {"type":"error","code":"ERR_...","message":"..."}

Behaviour rules — these are the point of the app, not decoration:
- Forward the upstream `usage` object verbatim, or null. Never estimate token
  counts, and never derive them from character counts.
- `upstreamMs` is the function's own measured wall time around the upstream
  call. Do not label it provider compute time.
- Read the provider key from function secrets. Never accept a key from the
  client, never return it, never log it.
- On upstream failure, emit an error frame carrying the real status code. Never
  substitute generated text for a failed call.

Part 3 — publish and tell me the arena.html URL and the function URL.
```

---

## GenSpark

```
Publish a single-file web app.

I am giving you index.html: a complete, self-contained multi-model comparison
arena. It has no external scripts, stylesheets, fonts, or images, and it must
stay that way.

Do this:
1. Create a page/app project with index.html as the entry file, unmodified.
2. Publish it and give me the public URL.
3. Open the published URL and confirm: the header shows a transport badge, the
   nav has six panels, and panel 6 ("Deploy") renders content. Tell me what you
   actually saw.

Do not:
- reformat, minify, or "optimise" the HTML/CSS/JS;
- add analytics, tag managers, CDN libraries, or web fonts;
- insert any API key into the page — published pages are shareable, so a key in
  the page is a leaked key. The page runs without one in offline mode, and uses
  a server relay for live models.
```

---

## Prompt hygiene

Two constraints are worth repeating in any prompt you write for these builders,
because agents tend to "helpfully" break both:

1. **Do not modify the file.** The evidence guarantees live in the page's own
   code. A reformat that drops the `UNAVAILABLE` handling turns an honest tool
   into a plausible-looking one.
2. **Report failures verbatim.** A builder that reports success without running
   the check produces exactly the class of unverified claim this app exists to
   avoid.
