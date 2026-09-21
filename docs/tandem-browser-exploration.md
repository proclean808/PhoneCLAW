# Tandem Browser — hands-on exploration

Source: <https://github.com/hydro13/tandem-browser> (MIT, v1.11.4, HEAD `3b613cf`)
Explored: 2026-09-21, in a headless Linux container.

## What it actually is

A local-first Electron browser that exposes the *live* browser session to AI
agents. Not a sidebar chat, not Playwright: the agent drives the same tabs,
cookies and logged-in sessions the human is using, via two control surfaces
served by the Electron main process on `127.0.0.1:8765`:

- **MCP** (stdio locally, Streamable HTTP at `/mcp` remotely)
- **HTTP REST** (Express; 146 endpoints published in the agent manifest,
  ~300 route handlers in source)

Three layers, strictly separated (`ARCHITECTURE.md`):

| Layer | Runs | Role |
|---|---|---|
| 3 — Webview | Chromium | the actual web pages; agents never inject here |
| 2 — Shell | renderer | browser UI (`shell/`), contextBridge only |
| 1 — Main | Node | 46 managers, security stack, API + MCP servers (`src/`) |

Agent clicks/typing go through `webContents.sendInputEvent()` — real OS-level
input, so page JS sees `Event.isTrusted === true` — rather than DOM injection.
That is also the anti-detection story.

Scale: ~112k lines of TS/JS across `src/` + `shell/`, 148 test files.

## Verified claims

Everything below was run, not read.

| Claim | Result |
|---|---|
| `npm run verify` (compile + lint + test + consistency) | **pass** — tsc clean, eslint clean, **3018 tests passed / 39 skipped across 152 files** in 28s, consistency check green |
| "257 tools" | **confirmed** — MCP `tools/list` over stdio returns exactly 257 (`tandem_navigate`, `tandem_click`, …) |
| `curl 127.0.0.1:8765/status` | **confirmed** — returns ready state, active tab, title, tab count, version, Cloudflare tab policy, live viewport metrics |
| Auth model | `/status`, `/agent*`, `/skill`, `/pairing/*`, previews are public; everything else needs a Bearer token auto-generated at `~/.tandem/api-token` (32 random bytes, file mode `0600`) |
| Self-describing bootstrap | `GET /agent` returns a Markdown startup sequence; `/agent/manifest` returns a machine-readable map of 29 endpoint groups / 21 capability families. An agent needs the base URL and nothing else |
| Semantic page access | Navigated to a live HTTPS site and got back extracted markdown text **and** an accessibility tree with `@ref` handles (`link "Skip to content" [@e2]`) for ref-based clicking/filling |
| Screenshot | `GET /screenshot` returned a 1332×820 PNG of the live page |
| Security perimeter is real | `/security/status` shows the Guardian active (`balanced` mode, 137 requests scored, avg decision 0.12 ms) with **468,148 blocklist entries** loaded into SQLite; `/security/events` logged per-script findings (`new-script-on-known-domain`) for the visited domain |
| SSRF/local-resource guard | `POST /navigate` to `file:///tmp/demo.html` was **rejected**: `"Unsafe URL scheme or private/loopback host"` — the agent cannot pivot the browser onto local files or loopback services |

## Sandbox caveats (important)

Two things did **not** work out of the box here, both environmental, not defects:

1. **`npm install` fails at `postinstall`.** `electron-rebuild` needs Electron's
   node headers from `www.electronjs.org`, which this container's egress policy
   denies (proxy answers 403 to CONNECT). The Electron binary itself, and all
   npm deps, install fine. On a normal machine this step just works.
2. **`better-sqlite3` therefore has no native binding.** It is a hard import in
   `src/security/security-db.ts` and `src/passwords/manager.ts`, so the app
   cannot boot without it. For this exploration it was replaced with a ~60-line
   shim mapping the used surface (`prepare/run/get/all/iterate`, `exec`,
   `pragma`, `transaction`, `close`) onto Node's built-in `node:sqlite`. The
   shim lives only in the throwaway `node_modules/` — nothing in the project was
   modified. It carried a 468k-row blocklist and the full security event log
   without complaint.

Also: Electron needed `--no-sandbox` (running as root) and `xvfb-run` for a
display, and Chromium needed `--proxy-server` to reach the internet in this
container. None of that applies on a desktop.

## Reproducing the run

```bash
git clone https://github.com/hydro13/tandem-browser && cd tandem-browser
npm install          # needs egress to www.electronjs.org for the rebuild step
npm run verify       # tsc + eslint + 3018 vitest tests + consistency check
npm start            # or: xvfb-run -a ./node_modules/.bin/electron . --no-sandbox
curl -sS http://127.0.0.1:8765/status
T=$(cat ~/.tandem/api-token)
curl -sS http://127.0.0.1:8765/agent                      # bootstrap guide (public)
curl -sS -H "Authorization: Bearer $T" http://127.0.0.1:8765/agent/manifest
curl -sS -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
  -d '{"url":"https://nodejs.org/en"}' http://127.0.0.1:8765/navigate
curl -sS -H "Authorization: Bearer $T" http://127.0.0.1:8765/snapshot
```

Note the enforced startup sequence: until an agent reads `/skill` and
`/agent/manifest`, other routes stay closed.

## Why it matters for PhoneCLAW

Tandem solves, for the desktop browser, the same shape of problem PhoneCLAW's
control plane solves for the phone:

- **Capability manifest over ad-hoc tools** — Tandem publishes
  `/agent/manifest` (typed endpoints + capability families) exactly the way the
  PhoneCLAW control plane publishes its capability registry with typed argument
  schemas. Both make the agent discover, not guess.
- **Policy before action** — the Guardian scores every request pre-navigation;
  PhoneCLAW evaluates policy rules on every plan. Same gate, different runtime.
- **Audit as a first-class store** — `/security/events` is a queryable SQLite
  log of what was flagged and why; PhoneCLAW persists plans/approvals/audit.
- **No fabricated success** — Tandem's `/status` reports real tab state and
  `/navigate` reports real errors, matching PhoneCLAW's rule that the server
  never claims execution happened.
- **Direct overlap**: `shell/chat/openclaw-backend.js` is a first-class chat
  backend that speaks to OpenClaw ("Wingman") over `ws://127.0.0.1:18789` with
  a signed device identity prepared by the main process, private keys never
  exposed to the renderer. That device-identity handshake is worth reading
  before designing PhoneCLAW's own pairing.

## Read next, in this order

1. `ARCHITECTURE.md` — layer boundaries and request flow
2. `src/api/server.ts` — auth classes, public route set, rate limiting
3. `src/security/` — guardian, prompt-injection guard, outbound guard, script guard
4. `src/mcp/tools/` — the 257 tools, grouped by domain
5. `SECURITY.md` — threat model (perimeter sits between *web content* and the
   human+agent "team", not between human and agent)
