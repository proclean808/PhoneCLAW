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
  evidence: string;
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
      },
      {
        gate: 'Event replay recreates identical derived episode state',
        status: 'PASS',
        evidence: `${R}: replay equals live state field-for-field`,
      },
      {
        gate: 'No provider-specific field is required in canonical Persona or Episode',
        status: 'PASS',
        evidence: 'PersonaPack has no provider/model field; verified in ' + T,
      },
      {
        gate: 'SEAT_ASSIGNED carries the complete immutable Seat snapshot required for replay',
        status: 'PASS',
        evidence: `${R}: every v1.0.1 required_payload key asserted present`,
      },
      {
        gate: 'Replay from empty state reconstructs the roster without seed/registry lookups',
        status: 'PASS',
        evidence: `${R}: roster rebuilt with persona and provider registries stubbed empty`,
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
      },
      {
        gate: 'Only the seat holding the floor lease can publish authoritative turn output',
        status: 'PASS',
        evidence: `${T}: non-holder publish returns FLOOR_NOT_HELD`,
      },
      {
        gate: 'Duplicate commands do not create duplicate state transitions',
        status: 'PASS',
        evidence: `${T} and ${P}: replayed command_id returns original events, head unchanged`,
      },
      {
        gate: 'Episode state survives client disconnect/reconnect',
        status: 'PASS',
        evidence: `${P}: state reloaded from Postgres by a fresh engine after the writer is discarded`,
      },
      {
        gate: 'A material command is traceable to actor, event, and resulting state',
        status: 'PASS',
        evidence: 'Every event carries actor and command_id; asserted in ' + T,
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
        evidence: 'Console re-reads server state after every command; no optimistic mutation',
      },
      {
        gate: 'Reload/reconnect does not fork episode reality',
        status: 'PASS',
        evidence: `${P}: durable store means a reload rehydrates the same log`,
      },
      {
        gate: 'At least two humans and three AI seats coexist in one room view',
        status: 'NOT_STARTED',
        evidence: 'Multi-human presence needs auth; only a single moderator identity exists',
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
      },
      {
        gate: 'Every generated turn records provider, model id, latency, tokens, cost where obtainable',
        status: 'PASS',
        evidence: `${T}: telemetry asserted end-to-end against a stubbed transport and a live 401`,
      },
      {
        gate: 'Two real cloud providers and one real local model complete distinct turns',
        status: 'BLOCKED',
        evidence: 'No provider credentials available in this environment; unverified',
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
      },
      {
        gate: 'Seat records are episode-specific and reproducible',
        status: 'PASS',
        evidence: `${R}: seat snapshots rebuild identically from the log`,
      },
      {
        gate: 'Tool and memory scopes are explicit and independently auditable',
        status: 'PASS',
        evidence: 'MemoryScope/ToolScope are structured objects on every snapshot',
      },
      {
        gate: 'Historical replay succeeds when the current Persona/Seat registry is unavailable',
        status: 'PASS',
        evidence: `${R}: replay run with the persona roster emptied`,
      },
      {
        gate: 'Changing a Seat binding emits a new event and never mutates SEAT_ASSIGNED',
        status: 'PASS',
        evidence: `${T}: original SEAT_ASSIGNED payload byte-compared before and after rebind`,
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
      },
      {
        gate: 'Material corrections require explicit authorized moderator approval',
        status: 'PASS',
        evidence: `${T}: proposal alone changes nothing; unauthorized approval returns NOT_AUTHORIZED`,
      },
      {
        gate: 'Every claim can link to supporting, contradicting, or unresolved evidence',
        status: 'PASS',
        evidence: `${T}: LINK_EVIDENCE accepts all three stances and rejects others`,
      },
      {
        gate: 'Replay recreates the visible timeline and derived state',
        status: 'PASS',
        evidence: `${R}`,
      },
      {
        gate: 'Starting from empty reducer state, the ordered stream rebuilds the full roster',
        status: 'PASS',
        evidence: `${R}: materialize() takes events only — it has no seed parameter`,
      },
      {
        gate: 'Changing or deleting current seed/config data does not alter replay results',
        status: 'PASS',
        evidence: `${R}: replay compared with registries emptied and repopulated`,
      },
      {
        gate: 'No field claims access to hidden model chain-of-thought',
        status: 'PASS',
        evidence: 'Contracts record published output and citations only',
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
    version: '0.2.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/arena/engine.ts'],
    acceptance_results: [
      {
        gate: 'Initial answers remain sealed until protocol permits reveal',
        status: 'PASS',
        evidence: `${T}: reveal before CLAIM_EXTRACTION returns SEALED_ROUND_VIOLATION; events API redacts`,
      },
      {
        gate: 'Consensus is not required; minority report survives synthesis',
        status: 'PASS',
        evidence: `${T}: minority report present after FINAL_ANSWERS`,
      },
      {
        gate: 'Scores remain independently inspectable',
        status: 'PASS',
        evidence: 'ScoreCard has no aggregate field',
      },
      {
        gate: 'Formal judging can hide model identity and shuffle candidate order',
        status: 'NOT_STARTED',
        evidence: 'Blinded judging engine not implemented',
      },
    ],
    known_limitations: [
      'Automated judging depends on M04 reaching PASS; no judge seat runs yet.',
    ],
    open_objections: [],
  },
  {
    module_id: 'M08_REALTIME_MEDIA_PHONE',
    name: 'Realtime Voice, Video, SIP and Human Handoff',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    acceptance_results: [],
    known_limitations: ['Requires LiveKit credentials and a SIP trunk; neither is provisioned.'],
    open_objections: [],
  },
  {
    module_id: 'M09_EXTERNAL_CHANNEL_ADAPTERS',
    name: 'Discord, Social and Messaging Adapters',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    acceptance_results: [],
    known_limitations: ['No channel tokens provisioned.'],
    open_objections: [],
  },
  {
    module_id: 'M10_PLATFORMULA_TOOL_SKILL_LAYER',
    name: 'Platformula.ONE Tool, AgentSkill, MCP and A2A Layer',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    acceptance_results: [],
    known_limitations: [],
    open_objections: [],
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
        evidence: 'Git repository; every source file under botcast-arena/ is tracked and committed',
      },
      {
        gate: 'Runtime ledger is not replaced by conversational memory',
        status: 'PASS',
        evidence: 'Authoritative state is the Postgres event log; no chat-derived state exists',
      },
      {
        gate: 'Canonical architecture is stored outside any single chat provider',
        status: 'PASS',
        evidence: `Contract v1.0.1 vendored at ${BUILD_CONTRACT_PATH} with its sha256 pinned in code`,
      },
      {
        gate: 'Deprecated architecture is marked and cannot silently re-enter the build',
        status: 'PASS',
        evidence: 'tests/integrity.test.ts fails the build if a removed module path reappears',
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
        evidence: 'Health returns 503 without a durable store; refusals carry the fail-closed contract',
      },
      {
        gate: 'Secrets are not stored in client code',
        status: 'PASS',
        evidence: 'All credentials read from process.env in nodejs-runtime routes only',
      },
      {
        gate: 'One provider can be disabled without taking down the Arena',
        status: 'PASS',
        evidence: `${T}: provider kill switch blocks one seat, episode continues`,
      },
      {
        gate: 'Per-seat and per-episode cost is visible',
        status: 'BLOCKED',
        evidence: 'Cost requires BOTCAST_MODEL_PRICING plus real provider calls',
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
  'At least two cloud providers completing real turns — no credentials available.',
  'At least one local model — no endpoint registered.',
  'Real phone caller as Participant — M08 not started.',
  'Real Discord or other external adapter — M09 not started.',
  'Blinded or identity-hidden judging mode — M07 partial.',
  'At least two humans — no authentication, so distinct humans are indistinguishable.',
];
