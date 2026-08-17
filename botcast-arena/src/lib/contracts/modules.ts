/**
 * M14_MASTER_HANDOFF — module status matrix.
 *
 * The build contract's integration_rule: "A module is not considered connected
 * merely because its UI renders; the canonical state transition and acceptance
 * evidence must be proven." Every PASS below points at a named test.
 */

export type ModuleStatus =
  | 'NOT_STARTED'
  | 'PLANNED'
  | 'IN_PROGRESS'
  | 'BLOCKED'
  | 'REVIEW_REQUIRED'
  | 'PASS'
  | 'FAIL'
  | 'DEFERRED';

export interface AcceptanceResult {
  gate: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_STARTED';
  /** Human-readable statement of what proves this gate. */
  evidence: string;
  /**
   * Artifacts the claim depends on, bound by content hash in
   * `evidence/attestation.json`. A PASS whose artifact is missing, or whose
   * hash has drifted since the last attested run, is invalidated by
   * `tests/integrity.test.ts` — a claim cannot outlive the code that proved it.
   * Empty only for gates that are not PASS.
   */
  evidence_refs: string[];
}

export interface ModuleRecord {
  module_id: string;
  name: string;
  version: string;
  status: ModuleStatus;
  artifact_refs: string[];
  acceptance_results: AcceptanceResult[];
  known_limitations: string[];
  open_objections: string[];
}

export const BUILD_CONTRACT_VERSION = '1.0.1';
export const BUILD_CONTRACT_SHA256 =
  '63630c4df02adf8bdaa902eb0149ce9666d1a620f39c88a45c1e65a471751f15';

/** Where the vendored copy of the contract lives, per M11. */
export const BUILD_CONTRACT_PATH =
  'contracts/platformula_botcast_master_build.v1.0.1.json';

const T = 'tests/acceptance.test.ts';
const R = 'tests/replay.test.ts';
const P = 'tests/postgres.test.ts';

export const MODULE_MATRIX: ModuleRecord[] = [
  {
    module_id: 'M01_CANONICAL_CONTRACTS',
    name: 'Canonical Contracts and Schemas',
    version: '1.0.1',
    status: 'PASS',
    artifact_refs: ['src/lib/contracts/*.ts', 'GET /api/contracts', BUILD_CONTRACT_PATH],
    acceptance_results: [
      {
        gate: 'Downstream modules consume contracts without importing another module’s internals',
        status: 'PASS',
        evidence: 'All arena/* and app/* imports resolve through @/lib/contracts; enforced by tests/integrity.test.ts',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Event replay recreates identical derived episode state',
        status: 'PASS',
        evidence: `${R}: replay equals live state field-for-field`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'No provider-specific field is required in canonical Persona or Episode',
        status: 'PASS',
        evidence: 'PersonaPack has no provider/model field; verified in ' + T,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'SEAT_ASSIGNED carries the complete immutable Seat snapshot required for replay',
        status: 'PASS',
        evidence: `${R}: every v1.0.1 required_payload key asserted present`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'Replay from empty state reconstructs the roster without seed/registry lookups',
        status: 'PASS',
        evidence: `${R}: roster rebuilt with persona and provider registries stubbed empty`,
        evidence_refs: ['tests/replay.test.ts'],
      },
    ],
    known_limitations: [
      'Recording/broadcast metadata and the tool/MCP capability contract remain unmodelled pending M08/M10.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M02_ARENA_CONTROL_PLANE',
    name: 'BotCast Arena Control Plane',
    version: '1.0.0',
    status: 'PASS',
    artifact_refs: [
      'src/lib/arena/engine.ts',
      'src/lib/arena/service.ts',
      'POST /api/episodes/[id]/commands',
    ],
    acceptance_results: [
      {
        gate: 'Two models and one human participate in one authoritative episode',
        status: 'PASS',
        evidence: `${T}: three model seats plus a human moderator seat in one episode`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Only the seat holding the floor lease can publish authoritative turn output',
        status: 'PASS',
        evidence: `${T}: non-holder publish returns FLOOR_NOT_HELD`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Duplicate commands do not create duplicate state transitions',
        status: 'PASS',
        evidence: `${T} and ${P}: replayed command_id returns original events, head unchanged`,
        evidence_refs: ['tests/acceptance.test.ts', 'tests/postgres.test.ts'],
      },
      {
        gate: 'Episode state survives client disconnect/reconnect',
        status: 'PASS',
        evidence: `${P}: state reloaded from Postgres by a fresh engine after the writer is discarded`,
        evidence_refs: ['tests/postgres.test.ts'],
      },
      {
        gate: 'A material command is traceable to actor, event, and resulting state',
        status: 'PASS',
        evidence: 'Every event carries actor and command_id; asserted in ' + T,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
    ],
    known_limitations: [
      'Floor lease expiry is evaluated on read rather than by a background timer, so an expired lease frees on next access rather than at the instant it lapses.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M03_SHARED_ROOM_UI',
    name: 'Shared Multi-Human / Multi-Agent Arena UI',
    version: '0.2.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/app/page.tsx', 'src/app/episode/[id]/console.tsx'],
    acceptance_results: [
      {
        gate: 'UI reflects authoritative floor state from M02, never local guesswork',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: the console sets episode state only inside refresh(), which reads the server — no optimistic mutation path exists',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Reload/reconnect does not fork episode reality',
        status: 'PASS',
        evidence: `${P}: durable store means a reload rehydrates the same log`,
        evidence_refs: ['tests/postgres.test.ts'],
      },
      {
        gate: 'At least two humans and three AI seats coexist in one room view',
        status: 'NOT_STARTED',
        evidence: 'Multi-human presence needs auth; only a single moderator identity exists',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'Polling transport rather than websockets.',
      'No authentication, so distinct human participants cannot be told apart.',
      'No donor fork performed, so no donor/license manifest is owed yet.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M04_MODEL_GATEWAY',
    name: 'Provider and Model Gateway',
    version: '0.3.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/arena/gateway.ts', 'POST /api/episodes/[id]/turns'],
    acceptance_results: [
      {
        gate: 'Unavailable pinned model becomes BLOCKED rather than silently substituting',
        status: 'PASS',
        evidence: `${T}: unconfigured provider raises PROVIDER_UNCONFIGURED; turns route blocks the seat`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Every generated turn records provider, model id, latency, tokens, cost where obtainable',
        status: 'PASS',
        evidence: `${T}: telemetry asserted end-to-end against a stubbed transport and a live 401`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Two real cloud providers and one real local model complete distinct turns',
        status: 'BLOCKED',
        evidence: 'No provider credentials available in this environment; unverified',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'The Anthropic call path is network-verified only as far as an unauthenticated 401 from api.anthropic.com; no successful completion has been observed because no API key is available here.',
      'The OpenAI-compatible path (openai, google, xai, openrouter, ollama) is implemented but has NOT been exercised against a live endpoint in this environment.',
      'Cost is null unless BOTCAST_MODEL_PRICING is supplied; no price table is shipped, because a guessed rate would be fabricated telemetry.',
      'No LiteLLM substrate yet; providers are called directly.',
    ],
    open_objections: [
      'M04 cannot reach PASS until at least two providers complete real turns with recorded telemetry.',
    ],
  },
  {
    module_id: 'M05_PERSONA_SEAT_REGISTRY',
    name: 'Persona Pack and Seat Registry',
    version: '1.0.1',
    status: 'PASS',
    artifact_refs: ['src/lib/contracts/persona.ts', 'src/lib/arena/personas.ts'],
    acceptance_results: [
      {
        gate: 'A Persona can be rebound between providers without changing its public identity',
        status: 'PASS',
        evidence: `${T}: REBIND_SEAT changes the binding while display_name and persona_id hold`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Seat records are episode-specific and reproducible',
        status: 'PASS',
        evidence: `${R}: seat snapshots rebuild identically from the log`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'Tool and memory scopes are explicit and independently auditable',
        status: 'PASS',
        evidence: `${T}: CHANGE_SEAT_SCOPE alters the derived scope while the immutable snapshot keeps the original`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Historical replay succeeds when the current Persona/Seat registry is unavailable',
        status: 'PASS',
        evidence: `${R}: replay run with the persona roster emptied`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'Changing a Seat binding emits a new event and never mutates SEAT_ASSIGNED',
        status: 'PASS',
        evidence: `${T}: original SEAT_ASSIGNED payload byte-compared before and after rebind`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
    ],
    known_limitations: [
      'Persona packs are seeded in code rather than served by a versioned registry service.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M06_EVIDENCE_LEDGER',
    name: 'Evidence, Claims, Provenance and Replay Ledger',
    version: '1.0.1',
    status: 'PASS',
    artifact_refs: [
      'src/lib/arena/store/*.ts',
      'GET /api/episodes/[id]/events',
      'GET /api/episodes/[id]/replay',
    ],
    acceptance_results: [
      {
        gate: 'Corrections are superseding events, never destructive edits',
        status: 'PASS',
        evidence: `${T}: original event byte-identical after an approved correction`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Material corrections require explicit authorized moderator approval',
        status: 'PASS',
        evidence: `${T}: proposal alone changes nothing; unauthorized approval returns NOT_AUTHORIZED`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Every claim can link to supporting, contradicting, or unresolved evidence',
        status: 'PASS',
        evidence: `${T}: LINK_EVIDENCE accepts all three stances and rejects others`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Replay recreates the visible timeline and derived state',
        status: 'PASS',
        evidence: `${R}`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'Starting from empty reducer state, the ordered stream rebuilds the full roster',
        status: 'PASS',
        evidence: `${R}: materialize() takes events only — it has no seed parameter`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'Changing or deleting current seed/config data does not alter replay results',
        status: 'PASS',
        evidence: `${R}: replay compared with registries emptied and repopulated`,
        evidence_refs: ['tests/replay.test.ts'],
      },
      {
        gate: 'No field claims access to hidden model chain-of-thought',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: source-wide scan rejects chain_of_thought/reasoning_trace/scratchpad style fields',
        evidence_refs: ['tests/integrity.test.ts'],
      },
    ],
    known_limitations: [
      'Derived scores are not yet computed, so "replay recreates derived scores" is proven only for timeline and episode state.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M07_DEBATE_JUDGING',
    name: 'Joust / Gauntlet Debate and Evaluation Engine',
    version: '1.0.0',
    status: 'IN_PROGRESS',
    artifact_refs: [
      'src/lib/contracts/judging.ts',
      'src/lib/arena/judging-view.ts',
      'src/lib/arena/engine.ts',
    ],
    acceptance_results: [
      {
        gate: 'Initial answers remain sealed until protocol permits reveal',
        status: 'PASS',
        evidence:
          'tests/acceptance.test.ts and tests/sealed-leak.test.ts: the plaintext never enters the ledger; a run-unique sentinel is absent from every observable surface including Postgres rows before reveal',
        evidence_refs: ['tests/acceptance.test.ts', 'tests/sealed-leak.test.ts'],
      },
      {
        gate: 'Formal judging can hide model identity and shuffle candidate order',
        status: 'PASS',
        evidence:
          'tests/judging.test.ts: the panel view is constructed from candidate_ref and text only (asserted to have exactly two fields), every seat id / persona id / display name / provider / model term is absent from it, the label-to-seat map is sealed in the ledger until reveal, a ballot naming a seat is refused, and candidate order varies across 12 runs',
        evidence_refs: ['tests/judging.test.ts'],
      },
      {
        gate: 'Consensus is not required',
        status: 'PASS',
        evidence:
          'tests/judging.test.ts: judges score independently and disagreeing ballots both survive; no consensus step exists',
        evidence_refs: ['tests/judging.test.ts'],
      },
      {
        gate: 'Minority report survives final synthesis',
        status: 'PASS',
        evidence: 'tests/acceptance.test.ts: a minority report is present after FINAL_ANSWERS',
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Scores remain independently inspectable rather than collapsed into one opaque number',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: ScoreCard carries no aggregate field; tests/judging.test.ts: per-seat summaries expose three separate means and no total',
        evidence_refs: ['tests/integrity.test.ts', 'tests/judging.test.ts'],
      },
    ],
    known_limitations: [
      'Judges are identified by id and score by hand or by API call; no automated judge seat runs, because that depends on M04 provider completions.',
      'Candidates are drawn from published turns of the round. Position-swapped judging from the M07 protocol list is not implemented.',
      'Blinding hides identity from the panel view and the ledger before reveal. It cannot hide an identity a seat discloses inside its own answer text — that is a content problem, not a plumbing one.',
      'Judging requires BOTCAST_SEAL_KEY; without it OPEN_JUDGING is refused rather than storing the assignment in clear.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M08_REALTIME_MEDIA_PHONE',
    name: 'Realtime Voice, Video, SIP and Human Handoff',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/contracts/channels.ts', 'src/lib/arena/engine.ts'],
    acceptance_results: [
      {
        gate: 'Recording/disclosure state is logged',
        status: 'PASS',
        evidence:
          'tests/channels.test.ts: disclosure text, consent and recording flag are recorded with a ledger position; recording without GRANTED consent is refused rather than logged after the fact',
        evidence_refs: ['tests/channels.test.ts'],
      },
      {
        gate: 'Real phone caller joins an Episode as a Participant',
        status: 'BLOCKED',
        evidence:
          'The Arena-side ingress is implemented and tested (a phone identity becomes one canonical Participant), but no SIP trunk or media substrate exists, so no real caller has joined. Unverified.',
        evidence_refs: [],
      },
      {
        gate: 'AI can greet and converse with caller',
        status: 'BLOCKED',
        evidence: 'Requires M04 provider completions and a media path; neither exists in this build.',
        evidence_refs: [],
      },
      {
        gate: 'Human barge-in revokes AI speaking lease inside measured threshold',
        status: 'BLOCKED',
        evidence:
          'Barge-in revocation is proven in tests/acceptance.test.ts, but "inside measured threshold" needs a real call to measure. No latency has been measured.',
        evidence_refs: [],
      },
      {
        gate: 'Warm transfer preserves context',
        status: 'BLOCKED',
        evidence:
          'The handoff record and its context ledger position are implemented and tested, but no media is transferred and no real call exists to warm-transfer. Unverified.',
        evidence_refs: [],
      },
      {
        gate: 'Only authorized seat receives granted vision frames/regions',
        status: 'NOT_STARTED',
        evidence: 'No vision permission model implemented.',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'No LiveKit, no SIP trunk, no media of any kind. This module is the Arena side of the boundary only — the contract an adapter would call.',
      'Caller identity is stored as a channel-scoped SHA-256 hash plus a redacted display label; the raw number never enters the Arena, so caller-number lookup is deliberately impossible.',
      'Handoff transfers context by ledger reference, not audio.',
    ],
    open_objections: [
      'M08 cannot reach PASS until a real phone caller joins through a real media substrate.',
    ],
  },
  {
    module_id: 'M09_EXTERNAL_CHANNEL_ADAPTERS',
    name: 'Discord, Social and Messaging Adapters',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/contracts/channels.ts', 'src/lib/arena/engine.ts'],
    acceptance_results: [
      {
        gate: 'Message/event from external channel maps to one canonical Participant/Episode',
        status: 'PASS',
        evidence:
          'tests/channels.test.ts: re-ingress of the same identity returns the same participant and increments a counter; an adapter supplying a different participant_id for a known identity cannot mint a second one; the same external id in two channels stays two participants',
        evidence_refs: ['tests/channels.test.ts'],
      },
      {
        gate: 'Outbound BotCast state changes are idempotent',
        status: 'PASS',
        evidence:
          'tests/acceptance.test.ts and tests/postgres.test.ts: a duplicate command_id returns the original events with no ledger growth, across instances; tests/channels.test.ts: repeated ingress is non-forking',
        evidence_refs: ['tests/acceptance.test.ts', 'tests/postgres.test.ts', 'tests/channels.test.ts'],
      },
      {
        gate: 'External reactions are imported as attributed signals, not treated as verified one-person-one-vote',
        status: 'PASS',
        evidence:
          'tests/channels.test.ts: weight class is derived from identity verification at import time, so a caller asking for VERIFIED_HUMAN on an unverified identity still gets EXTERNAL_SIGNAL',
        evidence_refs: ['tests/channels.test.ts'],
      },
      {
        gate: 'Discord disconnect does not destroy or fork the Episode',
        status: 'BLOCKED',
        evidence:
          'The channel-agnostic invariant is proven in tests/channels.test.ts — a disconnect only marks presence, the binding and ledger survive, and reconnect rejoins the same participant. But no Discord adapter is connected, so the Discord-specific gate is unverified.',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'No Discord, Slack, Telegram, WhatsApp, X or LinkedIn adapter exists. This is the ingress contract an adapter would call, not an adapter.',
      'External identifiers are accepted only as channel-scoped SHA-256 hashes; the Arena cannot resolve a hash back to a handle or number.',
      'No outbound delivery to any channel is implemented.',
    ],
    open_objections: [
      'M09 cannot reach PASS until a real external adapter connects.',
    ],
  },
  {
    module_id: 'M10_PLATFORMULA_TOOL_SKILL_LAYER',
    name: 'Platformula.ONE Tool, AgentSkill, MCP and A2A Layer',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/contracts/tools.ts', 'src/lib/arena/engine.ts'],
    acceptance_results: [
      {
        gate: 'Tool calls are permission-scoped and auditable',
        status: 'PASS',
        evidence:
          'tests/tools.test.ts: an ungranted tool is refused and the refusal is persisted as a DENIED invocation with a hashed argument set; a granted call records request and result hashes attributable to an actor',
        evidence_refs: ['tests/tools.test.ts'],
      },
      {
        gate: 'Remote A2A agent begins as observer until explicitly elevated',
        status: 'PASS',
        evidence:
          'tests/tools.test.ts: intake always yields OBSERVER (hostile role/seat fields in the payload are ignored); an observer invoking a tool gets OBSERVER_NOT_ELEVATED; only an authorized moderator can elevate, elevation must name a seat, and demotion revokes access',
        evidence_refs: ['tests/tools.test.ts'],
      },
      {
        gate: 'Unrestricted filesystem/shell/payment/broker tools are never exposed to generic seats by default',
        status: 'PASS',
        evidence:
          'tests/tools.test.ts: all four dangerous classes refused when the scope grant did not come from an authorized moderator; dangerous tools cannot opt out of confirmation; seats are created with no tool grants at all',
        evidence_refs: ['tests/tools.test.ts'],
      },
      {
        gate: 'One external MCP tool and one remote agent can participate without changing Arena core',
        status: 'BLOCKED',
        evidence:
          'No MCP server and no remote agent exist in this environment. A fixture standing in for either would be mock completion, so this is unverified.',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'No MCP client, no A2A transport, no connector health. `mcp_server_ref` and AgentCard are BotCast records describing an external thing, not a connection to one — nothing is dialled at intake.',
      'Task submission/status/artifacts/cancellation/handoff from the M10 build list is not implemented; only the invocation lifecycle is.',
      'AgentSkill package contract and sandbox rules are not implemented.',
      'Tool results are recorded by the caller. The Arena hashes and audits them but does not execute tools itself.',
    ],
    open_objections: [
      'M10 cannot reach PASS until a real external MCP tool and a real remote agent participate.',
    ],
  },
  {
    module_id: 'M11_PERSISTENCE_AND_PROJECT_MEMORY',
    name: 'Project Memory and Durable Artifact Storage',
    version: '1.0.0',
    status: 'IN_PROGRESS',
    artifact_refs: [BUILD_CONTRACT_PATH, 'src/lib/arena/store/postgres.ts', 'docs/ARCHITECTURE.md'],
    acceptance_results: [
      {
        gate: 'Code changes are version controlled',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: git ls-files confirms the tree is tracked and no credential-bearing file is committed',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Runtime ledger is not replaced by conversational memory',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: the service reads through the store and no ambient/local state may hold episodes',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Canonical architecture is stored outside any single chat provider',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: the vendored contract is recomputed and matched against its pinned sha256',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Deprecated architecture is marked and cannot silently re-enter the build',
        status: 'PASS',
        evidence: 'tests/integrity.test.ts fails the build if a removed module path reappears',
        evidence_refs: ['tests/integrity.test.ts'],
      },
    ],
    known_limitations: [
      'The Google Drive canonical root is not connected; the vendored contract file is the current canonical copy.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M12_DEPLOYMENT_OBSERVABILITY',
    name: 'Deployment, Security, Cost and Observability',
    version: '0.3.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['vercel.json', 'GET /api/health', '.github/workflows/'],
    acceptance_results: [
      {
        gate: 'Critical failures surface explicitly',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: every ErrorCode maps to a >=400 status and a fail_closed contract naming the refusing module',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'Secrets are not stored in client code',
        status: 'PASS',
        evidence:
          'tests/integrity.test.ts: no "use client" file reads process.env; provider route pins the nodejs runtime; credentials are never serialised',
        evidence_refs: ['tests/integrity.test.ts'],
      },
      {
        gate: 'One provider can be disabled without taking down the Arena',
        status: 'PASS',
        evidence: `${T}: provider kill switch blocks one seat, episode continues`,
        evidence_refs: ['tests/acceptance.test.ts'],
      },
      {
        gate: 'Per-seat and per-episode cost is visible',
        status: 'BLOCKED',
        evidence: 'Cost requires BOTCAST_MODEL_PRICING plus real provider calls',
        evidence_refs: [],
      },
    ],
    known_limitations: [
      'No dead-letter queue, backup/restore runbook, or RBAC beyond the correction-approval authority list.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M13_EDGE_OPTIONAL_6STACK',
    name: 'AlphaBetaBots 6 Stack Edge Runtime',
    version: '0.0.0',
    status: 'DEFERRED',
    artifact_refs: [],
    acceptance_results: [],
    known_limitations: ['Explicitly not a launch dependency per the decision register.'],
    open_objections: [],
  },
  {
    module_id: 'M14_MASTER_HANDOFF',
    name: 'Master Build Handoff and Review Gate',
    version: '0.3.0',
    status: 'BLOCKED',
    artifact_refs: ['GET /api/modules', '/status', 'docs/HANDOFF.md'],
    acceptance_results: [],
    known_limitations: [
      'Master review cannot pass without two cloud providers, a local model, a real phone caller, and a real external adapter.',
    ],
    open_objections: [
      'M04 has no observed successful provider completion.',
      'M08, M09 and M10 are not started.',
    ],
  },
];

/** Master-review items that remain unmet, for /status and GET /api/modules. */
export const MASTER_REVIEW_BLOCKERS: string[] = [
  'At least two cloud providers completing real turns — no API keys configured (M04).',
  'At least one local model — no endpoint registered (M04).',
  'Real phone caller as Participant — Arena-side ingress exists; no SIP trunk or media substrate (M08).',
  'Real Discord or other external adapter — Arena-side ingress exists; no adapter connected (M09).',
  'One external MCP tool and one remote agent — scoping and elevation exist; no MCP server or remote agent (M10).',
  'At least two humans — no authentication, so distinct humans are indistinguishable (M03).',
  'Per-seat and per-episode cost — needs BOTCAST_MODEL_PRICING and real provider calls (M12).',
];
