# ADR 0001 — PlatFormula.ONE Multi-Chat Command Hub

- **Status:** Accepted with amendments — extension of the existing PhoneClaw V1 architecture
- **Date:** 2026-08-05 (amended 2026-08-05, 1:18 AM PT)
- **Supersedes:** the Expo / React Native integration path for the mobile client
- **Extends:** `memory/PRD.md` (V1) — see [Relationship to V1](#relationship-to-v1)

## Normative statements

These govern every phase and override anything below that reads otherwise.

1. PhoneClaw's native Kotlin/Compose control plane remains authoritative.
2. Expo and React Native integration artifacts are superseded.
3. Local planning remains the V1 default.
4. Remote multi-model execution is explicit and policy-governed.
5. No provider may silently substitute for another.
6. Existing capability, approval and audit subsystems are extended rather than replaced.
7. StrongBox and Knox Vault hardening remain V1.1 deliverables.
8. Browser automation is a compatibility adapter, never authoritative execution evidence.

## Decision

Build a hybrid command hub, not a screen containing several chatbot websites.
The hub extends PhoneClaw V1; it does not redefine it.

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

### 1. API-native adapters — primary integration mechanism

> API-native adapters are the primary integration mechanism for explicitly
> configured remote models. They are not the default reasoning path for
> PhoneClaw V1.

The default execution policy is unchanged from V1:

| Path | Posture |
| --- | --- |
| Local/on-device planner | default |
| Configured cloud models | explicit task routing |
| Parallel multi-model runs | explicit user command or policy |
| Cross-provider fallback | disabled by default |
| Silent substitution | prohibited |

Phase 1 may build API adapters and multi-model orchestration, but their
existence does not change the V1 default execution policy. The planner remains
incapable of silently escalating to cloud inference.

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

**Resolved:** pure native Kotlin + Jetpack Compose is the authoritative mobile
target. The Expo 54 / React Native implementation path is superseded. The four
Kotlin contracts in `native-android-contracts/kotlin/` are rehosted as ordinary
native modules inside the Compose project. `expo-plugin/withPlatFormulaNative.ts`
becomes legacy migration scaffolding and is removed from the active integration
path.

```
apps/android-phoneclaw/
├── app/
│   ├── ui/                  # Jetpack Compose
│   ├── services/            # Accessibility, calls, foreground services
│   ├── policy/
│   ├── approvals/
│   ├── audit/
│   └── commandhub/
├── native-contracts/
├── termux-gateway/
└── secure-identity/
```

No WebView or Expo shell becomes the primary control plane. Browser sessions may
appear later as isolated compatibility workers, not as the Android foundation.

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

Do not assume direct IPC between the regular profile and Secure Folder. Treat
each as a separate node communicating through an authenticated broker using
signed, expiring envelopes.

### Identity and hardening are separate concerns

Node isolation is a V1 concern. Hardware-backed hardening is a V1.1 concern.
Conflating them would make Phase 1 wait on Knox for no reason.

**V1 — node isolation (available now):**

- Separate Personal and Secure Folder installations
- Independent UID, database, credentials, daemon and node identity
- `EncryptedSharedPreferences` or Android Keystore-backed token storage
- Signed broker messages between nodes
- No undocumented Secure Folder control

**V1.1 — hardening (later):**

- StrongBox-backed keys
- Knox Vault-backed device identity
- Hardware-bound session wrapping
- Key attestation
- Watch-mediated revocation and higher-risk approval controls

Knox Vault is therefore **not a Phase 1 dependency**. It is a prerequisite for
the hardened Phase 3 security profile, while the native command hub can operate
earlier under the existing V1 security contract.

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

## Client topology

Every client is subordinate to the shared protocol. The desktop application must
not become the canonical implementation whose abstractions are then awkwardly
forced onto Android.

```
Shared command protocol
├── Native Android client      (authoritative control plane)
├── Desktop/Tauri client       (net-new, subordinate)
├── Web administration client  (net-new, subordinate)
└── Browser-worker service     (compatibility adapter)
```

## Recommended production stack

```
Desktop/web shell     Next.js + React
Android shell         Kotlin + Jetpack Compose (authoritative)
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

**Phase 1A — hub contracts inside the existing architecture (authorized).**
Constrained to extending what V1 already has:

1. Extract shared `HubCommand` and `HubEvent` contracts.
2. Extend the current capability registry for `model.invoke`.
3. Extend the approvals queue for remote-model disclosure and cost authorization.
4. Add adapter interfaces without changing the active local planner.
5. Implement concurrent streaming and cancellation.
6. Preserve raw per-model branches in the audit/event graph.
7. Add explicit `BLOCKED_PROVIDER_FAILURE` and `BLOCKED_QUORUM_FAILURE` states.
8. Keep cloud adapters disabled until individually configured.

Not yet authorized: the desktop shell, browser workers, Expo migration work, and
Knox Vault hardening.

**Phase 1B — deterministic remote execution (authorized, Anthropic only).**
One production remote adapter; provider-neutral request normalization;
streaming timeout and cancellation propagation; bounded concurrency; retry
classification with no automatic cross-provider fallback; usage and cost
accounting; immutable provider-response evidence; approval binding and expiry
enforcement; provider health reporting; integration tests against recorded
protocol fixtures only.

The execution state machine is normative:

```
REQUESTED → POLICY_EVALUATED → APPROVAL_REQUIRED ──→ APPROVAL_EXPIRED
                                      ↓
                                  APPROVED → DISPATCHING → STREAMING
                                                              ├──→ COMPLETED
                                                              ├──→ CANCELLED
                                                              ├──→ PROVIDER_REJECTED
                                                              ├──→ PROVIDER_TIMEOUT
                                                              ├──→ TRANSPORT_FAILURE
                                                              └──→ PROTOCOL_FAILURE
```

No terminal failure may transition to another provider unless a new, explicit
routing decision and approval authorize it. Terminal states have no outgoing
edges at all, which is what makes that enforceable rather than advisory.

Non-negotiable invariants:

- Adapters cannot assign canonical graph identity.
- Adapters cannot create or approve capabilities.
- Approval binds provider, model, cost ceiling, disclosure hash and request hash.
- A changed request invalidates its approval.
- A changed provider or model invalidates its approval.
- Cost ceiling breach stops generation or requests renewed authorization.
- Cancellation propagates to the provider connection and the local event stream.
- Partial output is preserved and marked incomplete.
- Provider HTTP success is not semantic completion.
- Audit records redact credentials but retain enough evidence to reconstruct.

Not yet authorized: OpenAI, Gemini, browser workers, desktop UI, Expo migration
and Knox hardening, until the Anthropic path is proven end to end.

**Phase 1C-0 — contract versioning foundation (authorized).** Resolved before
any second provider or the Kotlin consumer, because retrofitting a wire version
after multiple consumers exist is far more expensive:

1. Explicit `schema_version` on every root command, event, approval, capability
   manifest, and the exported schema.
2. Supported-version negotiation.
3. Incompatible majors rejected *before* deserialization into execution objects.
4. Unknown-enum behaviour, split by consequence:
   - control-plane and security enums **fail closed**;
   - explicitly extensible informational enums **preserve** the unknown value
     without granting it behaviour.
5. Schema fingerprinting on approvals and run evidence.
6. Migration interfaces, with no implicit migration during live execution.

The newer-minor rule: a consumer may accept a newer minor version only when all
unrecognized fields are non-authoritative and no unknown enum can alter
permissions, routing, cost, approval, identity or terminal-state semantics.

```json
{
  "schema_version": { "major": 1, "minor": 0 },
  "schema_fingerprint": "sha256:..."
}
```

**Phase 1C — remaining API-native adapters.** OpenAI and Gemini behind the same
contract, plus the shared thread UI.

**Phase 2 — isolated browser workers.** Persistent Playwright contexts;
authenticated manual login bootstrap; browser tile streaming; accessibility-tree
parser; page-change detection; explicit `BLOCKED_UI_CHANGED`; no credential
scraping or hidden login automation.

**Phase 3 — S26 Ultra control plane.** Native Compose client; voice command
parser; AndroidX WebKit profiles; Termux local-model adapter; Knox-backed device
identity; Secure Folder node broker; Watch approval and revocation;
physical-device load, thermal and failure testing.

## Relationship to V1

This ADR **extends** the V1 architecture recorded in `memory/PRD.md`. The four
conflicts raised against the original draft are resolved as follows.

**1. Cloud reasoning stays non-default. (Corrected.)** The original draft made
hosted APIs the primary execution substrate, inverting V1's stance. That
inversion is withdrawn. Local/on-device planning remains the V1 default; remote
models are reached only by explicit task routing, and parallel multi-model runs
only by explicit user command or policy. The V1 anti-fabrication rule carries
forward verbatim: when a model's output does not parse, record that fact and
degrade to a labeled parser rather than silently substituting another provider.
Cross-provider fallback is disabled by default and requires explicit primary
failure.

**2. Knox is not a Phase 1 dependency. (Corrected.)** The original draft
conflated node identity with hardware hardening.
`native-android-contracts/README.md` is right that V1 uses
`EncryptedSharedPreferences` with StrongBox "slated for V1.1". Node isolation —
separate installations, independent UID and database, signed broker messages —
is available under the existing V1 security contract and is what the command hub
needs. StrongBox and Knox Vault remain V1.1 deliverables and gate only the
hardened Phase 3 security profile.

**3. The Android target is resolved: native Kotlin/Compose. (Settled.)** The
Compose application is the authoritative control plane. The four Kotlin
contracts are rehosted as ordinary native modules under
`apps/android-phoneclaw/`; `withPlatFormulaNative.ts` is retired from the active
integration path and kept only as legacy migration scaffolding. Expo is no
longer an architectural dependency. This unblocks Phase 3 planning.

**4. The desktop shell is net-new and subordinate. (Confirmed.)** V1 has no
desktop target, so this conflicts with nothing. It sits under the shared command
protocol alongside the Android client and must not become the canonical
implementation.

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
real model sessions, with API adapters as the integration mechanism for
explicitly configured remote models and isolated browser/app containers as
compatibility adapters. Local planning remains the default path. That
architecture creates the PromptQL reciprocal being targeted: one human, multiple
simultaneous models, shared threads, deterministic orchestration and
redistribution-ready outputs — layered onto PhoneClaw V1 rather than replacing
it.
