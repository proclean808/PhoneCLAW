# ADR 0001 — PlatFormula.ONE Multi-Chat Command Hub

- **Status:** Accepted
- **Date:** 2026-08-05
- **Supersedes:** parts of `memory/PRD.md` (V1 scope) — see [Relationship to V1](#relationship-to-v1)

## Decision

Build a hybrid command hub, not a screen containing several chatbot websites.

```
┌──────────────────────────────────────────────────────────┐
│                 PlatFormula Command Hub                  │
│  prompt │ voice │ files │ model selection │ approvals    │
├──────────────────────────────────────────────────────────┤
│ Conversation Fabric                                      │
│ shared thread · branches · roles · provenance · replay    │
├──────────────────────────────────────────────────────────┤
│ Swarm Planner + Policy Gate                              │
│ parallel / sequential / debate / judge / specialist       │
├───────────────┬───────────────┬──────────────────────────┤
│ API Adapters  │ Browser Agents│ Local Model Adapters     │
│ GPT           │ isolated tabs │ llama.cpp / Ollama       │
│ Claude        │ Playwright    │ Gemma / Qwen / Mistral   │
│ Gemini        │ authenticated │ Termux                   │
└───────────────┴───────────────┴──────────────────────────┘
```

The browser or Android shell is merely the viewport. The durable product is the
command protocol, conversation graph, policy gate, adapter SDK, arbitration
engine and audit ledger.

## Core operating model

A single command such as:

```
/research --models gpt,claude,gemini,local \
  --mode parallel \
  --arbitrate quorum \
  --preserve-individual-responses
```

would:

1. Create one immutable task envelope.
2. Attach the shared conversation context and files.
3. Dispatch the request concurrently to every selected adapter.
4. Stream each response into its own pane.
5. Preserve every raw answer.
6. Run comparison, contradiction detection and citation validation.
7. Produce a synthesized answer only after the policy gate passes.
8. Write the complete execution trace to the append-only audit ledger.

## The implementation split

### 1. API-native adapters — primary path

Use official APIs for OpenAI, Claude, Gemini, OpenRouter and local inference.
OpenAI, Anthropic and Google each expose supported programmatic messaging or
streaming interfaces.

Each adapter implements one internal contract:

```ts
interface ModelAdapter {
  id: string;
  capabilities(): Promise<CapabilityManifest>;
  createSession(input: SessionInput): Promise<SessionHandle>;
  stream(request: HubRequest): AsyncIterable<HubEvent>;
  cancel(runId: string): Promise<void>;
  health(): Promise<HealthStatus>;
}
```

This provides deterministic routing, normalized telemetry and centralized
security without reducing every model to the lowest common denominator.

### 2. Browser-session adapters — compatibility path

Some consumer chatbot features exist only in their websites or apps. For those,
run one isolated browser context per service/account behind the hub. Playwright
`BrowserContext`s provide independent browser sessions with separate session
state while sharing one browser runtime.

```
Chromium process
├── context-openai
│   └── authenticated ChatGPT page
├── context-anthropic
│   └── authenticated Claude page
├── context-google
│   └── authenticated Gemini page
└── context-specialist
    └── another permitted chatbot
```

Do not build the desktop hub as a collection of ordinary `<iframe>` elements.
Sites can prohibit framing through `X-Frame-Options` or CSP `frame-ancestors`;
the browser correctly refuses to render them. Instead, render remote browser
sessions through Chromium DevTools Protocol screenshots or screencasts,
Playwright-controlled pages, accessibility-tree extraction, explicit
command/event bridges, and a tile view inside the hub.

The browser adapter remains a controlled compatibility layer — not the system of
record.

## Android implementation

For the S26 Ultra, use a native Kotlin/Jetpack Compose shell connected to the
same command fabric.

```
PhoneClaw Android Shell
├── Compose command center
├── Voice gateway
├── Model result panes
├── Approval queue
├── Local encrypted event store
├── Termux gateway
├── Web session workers
└── Knox-backed identity and key service
```

### Mobile web-session isolation

Current AndroidX WebKit includes multi-profile WebView APIs, with
profile-specific cookies, web storage, geolocation permissions and service
workers. This is the appropriate primitive for several separately authenticated
web sessions inside one Android application.

```
WebView profile: chatgpt-primary
WebView profile: claude-primary
WebView profile: gemini-primary
WebView profile: research-secondary
```

Each profile receives an isolated cookie manager, isolated local and session
storage, isolated permissions, its own credential reference, separate network
policy, a separate event channel, and an independent process where stronger
fault isolation is needed.

Android also requires distinct WebView data directories when WebView is used
from multiple processes.

### Stronger app-level isolation

For actual native chatbot applications, use Android profile/container boundaries
rather than trying to embed APKs inside your APK:

```
PERSONAL profile
├── PhoneClaw command hub
├── chatbot app instances
└── regular credentials

KNOX_VAULT / Secure Folder
├── second app installations
├── separate identities
└── protected conversations
```

Android work profiles separate work apps and data from the personal profile,
while Samsung Secure Folder provides a private encrypted application space.
Knox Vault should protect cryptographic keys and session-wrap keys; it is an
isolated subsystem with its own processor, memory and secure storage.

Do not assume direct IPC between the regular profile and Secure Folder. Treat
each as a separate node communicating through an authenticated broker using
signed, expiring envelopes.

## Command grammar

The command hub needs a concise, model-independent grammar:

```
/ask all "Evaluate this architecture"
/ask gpt,claude --parallel "Find implementation risks"
/debate architect,critic,security --rounds 2
/compare last --dimensions accuracy,cost,latency,citations
/route "Build the Android module" --policy best-coder
/branch claude-response-17
/merge branches 17,21 --judge gemini
/cancel run_01J...
/approve action_01J...
/export thread --format markdown
```

Voice maps into the same command AST. It must not create a second execution
system.

## Shared conversation structure

Do not force all providers into one flat transcript. Store a conversation graph:

```
Workspace
 └── Thread
      ├── User turn
      ├── GPT branch
      ├── Claude branch
      ├── Gemini branch
      ├── Local-model branch
      ├── Critique edges
      └── Synthesized resolution
```

Minimum records:

```ts
type HubEvent = {
  eventId: string;
  workspaceId: string;
  threadId: string;
  branchId: string;
  runId: string;
  parentEventId?: string;
  actor: string;
  eventType:
    | "USER_INPUT"
    | "MODEL_DELTA"
    | "TOOL_CALL"
    | "TOOL_RESULT"
    | "APPROVAL_REQUIRED"
    | "ERROR"
    | "FINAL";
  payload: unknown;
  sourceRefs: SourceReference[];
  createdAt: string;
  hash: string;
};
```

## Concurrency and arbitration

Use bounded concurrency rather than blindly firing every model.

```
Task received
      ↓
Capability filter
      ↓
Cost / privacy / latency policy
      ↓
Concurrent adapter dispatch
      ↓
Incremental response streams
      ↓
Evidence and contradiction analysis
      ↓
Quorum or judge stage
      ↓
Final response or BLOCKED_INSUFFICIENT_QUORUM
```

Supported execution modes:

| Mode | Behavior |
| --- | --- |
| Parallel | Same request sent simultaneously |
| Specialist | Subtasks routed by capability |
| Debate | Agents critique one another |
| Pipeline | Output from one becomes input to another |
| Quorum | Requires agreement above threshold |
| Judge | Designated model selects or synthesizes |
| Shadow | Secondary model runs without influencing output |
| Fallback | Invoked only after explicit primary failure |

Cross-model fallback remains disabled by default. A failed Claude request must
not silently become a Gemini response.

## Recommended production stack

```
Desktop/web shell     Next.js + React
Android shell         Kotlin + Jetpack Compose
Desktop runtime       Tauri 2
Control API           FastAPI or TypeScript/Fastify
Realtime transport    WebSocket + MessagePack
Workflow engine       LangGraph or custom deterministic FSM
Provider router       LiteLLM behind the policy engine
Browser workers       Playwright + Chromium
Local inference       llama.cpp / Ollama through Termux
Primary database      PostgreSQL
Device event cache    encrypted SQLite
Event delivery        NATS JetStream
Secrets               Knox Keystore / Vault + server KMS
Authentication        passkeys + device-bound identity
Observability         OpenTelemetry
```

LiteLLM should normalize provider calls. It should not decide when to run a
swarm, select the arbitration policy or authorize tools. Those responsibilities
remain in the Swarm Planner and Policy Gate.

## Security boundaries

Every command envelope should include:

```json
{
  "command_id": "cmd_...",
  "issuer_device": "s26-primary",
  "workspace_id": "ws_...",
  "issued_at": "...",
  "expires_at": "...",
  "nonce": "...",
  "requested_capabilities": ["model.invoke"],
  "approval_class": "LOW_RISK",
  "signature": "..."
}
```

Mandatory controls:

- API credentials never enter WebViews or model prompts.
- Browser cookies remain inside their assigned profile.
- Models receive capabilities, not unrestricted shell access.
- Tool calls require schema validation and capability authorization.
- Sensitive actions require Watch or biometric approval.
- Browser automation fails closed when selectors or page semantics change.
- Every output retains provider, model, latency, cost and provenance.
- UI state is never treated as proof that an action succeeded.
- No bypassing CAPTCHAs, access controls or provider restrictions.

## Build sequence

**Phase 1 — API-native command hub.** Shared thread UI; OpenAI, Claude, Gemini
and local adapters; concurrent streaming; preserved individual outputs;
cancellation; deterministic arbitration; append-only events; real authentication
and billing telemetry.

**Phase 2 — isolated browser workers.** Persistent Playwright contexts;
authenticated manual login bootstrap; browser tile streaming; accessibility-tree
parser; page-change detection; explicit `BLOCKED_UI_CHANGED`; no credential
scraping or hidden login automation.

**Phase 3 — S26 Ultra control plane.** Native Compose client; voice command
parser; AndroidX WebKit profiles; Termux local-model adapter; Knox-backed device
identity; Secure Folder node broker; Watch approval and revocation;
physical-device load, thermal and failure testing.

## Relationship to V1

This ADR is a deliberate departure from the V1 scope recorded in
`memory/PRD.md`. Four points are reversed or newly required, and each needs an
explicit owner decision before the phase that depends on it starts.

**1. Cloud reasoning moves from opt-in to primary.** V1 lists "cloud reasoning
as default" as explicitly out of scope, with the opt-in path "deliberately
unwired", and the planner "never a cloud fallback". This ADR makes hosted APIs
the primary execution substrate. The V1 anti-fabrication rule survives intact
and should be carried forward verbatim: when a model's output does not parse,
record that fact and degrade to a labeled parser rather than silently
substituting another provider. The new `Fallback` mode preserves this — it is
disabled by default and requires explicit primary failure.

**2. Knox is promoted from V1.1 to load-bearing.** `native-android-contracts/README.md`
states there is "no Knox StrongBox glue in V1" and that auth tokens live in
`EncryptedSharedPreferences`, with StrongBox "slated for V1.1". Phase 3 here
depends on Knox-backed device identity and Knox Vault key protection. That V1.1
work is a prerequisite for Phase 3, not a parallel track.

**3. The Android shell stack changes.** The existing client is Expo 54 /
expo-router / React Native 0.81.5, and the Kotlin contracts in
`native-android-contracts/` are written to be merged into an
`expo prebuild`-generated project via `expo-plugin/withPlatFormulaNative.ts`.
This ADR specifies a native Kotlin/Jetpack Compose shell. Those are different
targets. Either the existing contracts get rehosted in a pure-Compose app — at
which point the Expo config plugin stops being the integration path — or the
Compose "shell" is scoped to new surfaces while the Expo app remains the
control plane. This is unresolved and blocks Phase 3 planning.

**4. The desktop shell is new.** V1 has no desktop target. Next.js + React and
Tauri 2 are additive, so this conflicts with nothing, but it is net-new surface
area rather than a migration.

**What carries over cleanly.** The V1 capability registry, policy rules,
approvals queue and append-only audit records map directly onto this ADR's
Policy Gate, approval class and audit ledger. The V1 rule that the Termux
gateway "rejects any capability_id not in a Termux-side allowlist" is the same
principle as "models receive capabilities, not unrestricted shell access". The
existing audit evidence model — `gateway_url`, request payload with the auth
token redacted, response payload — is a working precedent for the provenance
requirement that "every output retains provider, model, latency, cost and
provenance". Phase 1 should extend these rather than replace them.

## Bottom line

The viable product is one conversation and command fabric controlling multiple
real model sessions, with APIs as the execution substrate and isolated
browser/app containers as compatibility adapters. That architecture creates the
PromptQL reciprocal being targeted: one human, multiple simultaneous models,
shared threads, deterministic orchestration and redistribution-ready outputs.
