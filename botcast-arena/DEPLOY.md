# Build · Deploy · Publish

One artifact, five hosts. `index.html` has **no external script, stylesheet,
font, or image**, so every host below is really just "put this file somewhere it
can be served". Only the transport differs.

Before you start, decide which transport the deployment will use:

| Goal | Transport | What you must deploy |
| --- | --- | --- |
| Show the UI, verify the pipeline, no account | `offline` | `index.html` only |
| Published page that talks to real models | `relay` | `index.html` + a relay |
| Private/local endpoint you control | `direct` | `index.html` only (key typed at runtime) |
| Inside Poe | `poe` | `index.html` only |

> **Never publish a page in `direct` mode with a key typed into it.** Anyone who
> opens the published URL can read it from the page. Published deployments use
> the relay, which keeps the key in server environment variables.

A note on accuracy: the exact control names in these products change often. The
steps below describe the *shape* of each deployment — file in, service up, URL
out — rather than quoting menu labels that may have moved.

---

## 1. Manus AI

**Shape:** agent workspace → hosted static site, optionally plus a Node service.

**Static publish (offline transport, zero configuration)**

1. Upload `index.html` into the task workspace (drag it in, or have Manus fetch
   it from this repo).
2. Ask Manus to deploy the folder as a website and give you the public URL.
3. Open it. Runtime shows `OFFLINE (SIMULATED)`; runs complete and export
   receipts marked `simulated: true`.

**With live models (relay transport)**

1. Also upload `server/`.
2. Have Manus run the relay as a long-running service and expose its port:
   ```bash
   node server/relay.mjs
   ```
   with environment: `UPSTREAM_API_KEY=<key>`,
   `UPSTREAM_BASE_URL=https://api.openai.com/v1` (or your provider),
   optional `ALLOWED_MODELS=gpt-4o-mini,gpt-4o`, and `PORT` as the host requires.
   `server/Dockerfile` is there if the host prefers a container.
3. The relay serves the page too, so the simplest deployment is: publish the
   service URL and stop there — same origin, no CORS.
4. If the page is published separately from the relay, set
   `CORS_ORIGIN=https://<your-page-origin>` on the relay and open the page as
   `…/?transport=relay&relay=https://<relay-host>`.

**Verify:** `curl https://<relay-host>/api/arena/health` → `upstreamConfigured: true`,
then run one branch in the Arena and check the trace row has a duration and, if
your provider reports usage, token counts.

---

## 2. Emergent

**Shape:** this repo already is an Emergent project (FastAPI backend + Expo
frontend). The relay ships inside the backend you already deploy.

1. `backend/arena_relay.py` is in place, and `backend/server.py` mounts it only
   when the flag is set — default behaviour of the control plane is unchanged.
2. Set on the backend environment:
   ```
   ARENA_RELAY_ENABLED=true
   ARENA_UPSTREAM_BASE_URL=https://api.openai.com/v1
   ARENA_UPSTREAM_API_KEY=<key>
   # optional
   ARENA_ALLOWED_MODELS=gpt-4o-mini,claude-sonnet-4-5
   ARENA_UPSTREAM_TIMEOUT_S=180
   ```
3. Restart the backend (`uvicorn server:app --host 0.0.0.0 --port 8001`, or the
   platform's restart). Confirm:
   ```bash
   curl "$EXPO_PUBLIC_BACKEND_URL/api/arena/health"
   ```
4. Serve the page. Either:
   * open `botcast-arena/index.html` locally and point the relay base at your
     backend URL, or
   * copy it into the Expo web build's static assets and reach it at
     `/botcast-arena/index.html`.
5. Set the relay base to the backend URL (`Transport → Server relay → Probe`) or
   append `?transport=relay&relay=<backend-url>`.
6. Deploy from the Emergent UI as usual; the relay goes out with the backend
   container.

CORS is already `allow_origins=["*"]` in `backend/server.py`, so a page served
from another origin can reach the relay. Tighten that if you tighten anything.

---

## 3. Lovable

**Shape:** generated React/Vite app + a Supabase edge function for the relay.

**Fastest path — publish the page as-is**

1. Create a project (prompt in `PROMPTS.md`).
2. Add this file to the project as `public/arena.html`. Files in `public/` are
   served verbatim, so the Arena ships untouched next to whatever Lovable
   generates.
3. Publish → the page is live at `https://<project>.lovable.app/arena.html`,
   running on the offline transport.

**With live models**

1. Enable the backend for the project, then add an edge function named
   `arena-chat` implementing the same contract as `server/relay.mjs`:
   `POST` accepting `{model, messages, stream}` and returning the arena SSE
   frames, with the provider key read from the function's secrets — never from
   the client.
2. Add a `GET`-able health route returning the health JSON, so the page's probe
   succeeds.
3. Open the page with `?transport=relay&relay=https://<project-ref>.functions.supabase.co/arena-chat`
   — or set the relay base in the UI — matching whatever base path your function
   is served under, so that `<base>/api/arena/chat` resolves. The simplest
   arrangement is a function that routes both `/api/arena/health` and
   `/api/arena/chat` itself.
4. Publish again.

Keep the key in Supabase function secrets. Lovable projects are shareable, and a
key in client code travels with the share.

---

## 4. GenSpark

**Shape:** AI Developer / Super Agent project → published page.

1. Create a page or app project and upload `index.html` as the entry file (or
   paste its contents into the project's HTML file).
2. Publish. The page runs immediately on the offline transport — no key, no
   backend, and every branch is labelled `SIMULATED`.
3. For live models, deploy `server/relay.mjs` on any host you control (see the
   Manus section or `server/Dockerfile`), set `CORS_ORIGIN` to the published
   GenSpark origin, and publish the page URL with:
   ```
   https://<published-url>/?transport=relay&relay=https://your-relay.example.com
   ```
4. Do not use `direct` mode on a published GenSpark page: published pages are
   shareable by default, and the key would be readable by anyone with the link.

---

## 5. Poe Canvas (original host, unchanged)

1. Paste `index.html` into a Poe Canvas app.
2. `window.Poe` is detected automatically; the transport badge reads `POE`.
3. Identifiers must be **exact Poe bot handles** — the Open-Weight Router will
   refuse to paste a Hugging Face checkpoint id into a Poe run.
4. Provider token counts, internal tool calls and model-side fan-out stay
   `UNAVAILABLE`: the embed API does not expose them.
5. Browser storage is disabled in Canvas, so export any receipt you want to keep.

---

## Post-deploy checklist

Run this on every host, in order. It takes about a minute and catches the
failures that otherwise look like model problems:

1. **Page loads** and the runtime line names a transport and a host label.
2. **Panel 6 (Deploy)** renders — proves the whole script executed.
3. **Offline run**: type any objective, run, confirm branches complete and are
   labelled `SIMULATED`.
4. **Panel 5 (Controls) → Run control audit**: every row `PASS`. `No opaque
   external scripts` failing means the host injected something into the page.
5. **Relay probe** (if using a relay): `Probe` reports a version, and
   `/api/arena/health` shows `upstreamConfigured: true`.
6. **One live branch**: run a single identifier first. A wrong model id fails as
   `ERR_RELAY_HTTP_400` with the upstream message in the receipt — that is the
   system working, not hiding.
7. **Export a trace** and read it: `transport`, `simulated`, `tokenSource` and
   the `unavailable` list should all match what you actually deployed.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Badge stuck on `OFFLINE` | no transport probed OK | check relay URL, or select the transport explicitly |
| `ERR_RELAY_UNREACHABLE` | wrong base URL, or CORS | probe `/api/arena/health` in a browser tab; set `CORS_ORIGIN` |
| `ERR_RELAY_HTTP_503` | relay has no key | set `UPSTREAM_API_KEY` / `ARENA_UPSTREAM_API_KEY` |
| `ERR_RELAY_HTTP_400` | model id not accepted upstream | use an id your endpoint serves; check `ALLOWED_MODELS` |
| `ERR_TIMEOUT` | branch exceeded the timeout | raise the branch timeout, or the relay's `UPSTREAM_TIMEOUT_MS` |
| `ERR_SENDER_MISMATCH` (Poe) | reply came from another bot | correct the handle spelling |
| Streaming arrives in one lump | a proxy buffers SSE | disable buffering (`x-accel-buffering: no` is already sent) |
