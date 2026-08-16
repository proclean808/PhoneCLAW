/**
 * M14_MASTER_HANDOFF — module status matrix.
 *
 * The build contract's integration_rule: "A module is not considered connected
 * merely because its UI renders; the canonical state transition and acceptance
 * evidence must be proven." This matrix is therefore deliberately unflattering.
 * Only M01 and the implemented slice of M02/M06 claim progress; everything that
 * needs a real provider, phone line, or channel is NOT_STARTED because this
 * deployment has none of those credentials.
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

export interface ModuleRecord {
  module_id: string;
  name: string;
  version: string;
  status: ModuleStatus;
  artifact_refs: string[];
  known_limitations: string[];
}

export const BUILD_CONTRACT_VERSION = '1.0.0';
export const BUILD_CONTRACT_SHA256 =
  '263e1e566236a8dfb13647c1a78c39e346311e66c7ebb0a91bba7d7e247cd697';

export const MODULE_MATRIX: ModuleRecord[] = [
  {
    module_id: 'M01_CANONICAL_CONTRACTS',
    name: 'Canonical Contracts and Schemas',
    version: '0.1.0',
    status: 'REVIEW_REQUIRED',
    artifact_refs: ['src/lib/contracts/*.ts', 'GET /api/contracts'],
    known_limitations: [
      'Recording/broadcast metadata and the tool/MCP capability contract are stubbed pending M08/M10.',
      'Replay equivalence is proven by tests/replay.test.mjs on the implemented event set only.',
    ],
  },
  {
    module_id: 'M02_ARENA_CONTROL_PLANE',
    name: 'BotCast Arena Control Plane',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/arena/engine.ts', 'POST /api/episodes/[id]/commands'],
    known_limitations: [
      'State lives in an in-process store. On Vercel serverless this does NOT survive across instances or cold starts, so the gate "episode state survives client disconnect/reconnect" is NOT met until Postgres is wired.',
      'Floor lease expiry is evaluated on read, not by a background timer.',
    ],
  },
  {
    module_id: 'M03_SHARED_ROOM_UI',
    name: 'Shared Multi-Human / Multi-Agent Arena UI',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/app/page.tsx', 'src/app/episode/[id]/page.tsx'],
    known_limitations: [
      'Reads authoritative floor state from M02 by polling; no websocket transport yet.',
      'No donor fork performed — interaction patterns are reimplemented against BotCast APIs, so no donor/license manifest is owed yet.',
    ],
  },
  {
    module_id: 'M04_MODEL_GATEWAY',
    name: 'Provider and Model Gateway',
    version: '0.0.0',
    status: 'BLOCKED',
    artifact_refs: ['src/lib/arena/gateway.ts'],
    known_limitations: [
      'No provider credentials are configured in this deployment. Every model turn returns PROVIDER_UNCONFIGURED and fails closed, which is the contract-correct behavior — it must never silently substitute a provider.',
    ],
  },
  {
    module_id: 'M05_PERSONA_SEAT_REGISTRY',
    name: 'Persona Pack and Seat Registry',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/contracts/persona.ts', 'src/lib/arena/personas.ts'],
    known_limitations: [
      'Persona packs are seeded in code, not stored in a versioned registry service.',
    ],
  },
  {
    module_id: 'M06_EVIDENCE_LEDGER',
    name: 'Evidence, Claims, Provenance and Replay Ledger',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/arena/ledger.ts', 'GET /api/episodes/[id]/events'],
    known_limitations: [
      'Append-only in memory. Durability requires the same Postgres work as M02.',
    ],
  },
  {
    module_id: 'M07_DEBATE_JUDGING',
    name: 'Joust / Gauntlet Debate and Evaluation Engine',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['src/lib/arena/engine.ts (phase machine, sealed answers)'],
    known_limitations: [
      'Phase machine, answer sealing and minority-report preservation are implemented; automated judging is not, because it depends on the blocked M04 gateway.',
    ],
  },
  {
    module_id: 'M08_REALTIME_MEDIA_PHONE',
    name: 'Realtime Voice, Video, SIP and Human Handoff',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    known_limitations: ['Requires LiveKit credentials and a SIP trunk. Neither is provisioned.'],
  },
  {
    module_id: 'M09_EXTERNAL_CHANNEL_ADAPTERS',
    name: 'Discord, Social and Messaging Adapters',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    known_limitations: ['No channel tokens provisioned.'],
  },
  {
    module_id: 'M10_PLATFORMULA_TOOL_SKILL_LAYER',
    name: 'Platformula.ONE Tool, AgentSkill, MCP and A2A Layer',
    version: '0.0.0',
    status: 'NOT_STARTED',
    artifact_refs: [],
    known_limitations: [],
  },
  {
    module_id: 'M11_PERSISTENCE_AND_PROJECT_MEMORY',
    name: 'Project Memory and Durable Artifact Storage',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['git repository', 'docs/ARCHITECTURE.md'],
    known_limitations: [
      'Code is version controlled; the canonical Drive root and runtime ledger storage are not yet connected.',
    ],
  },
  {
    module_id: 'M12_DEPLOYMENT_OBSERVABILITY',
    name: 'Deployment, Security, Cost and Observability',
    version: '0.1.0',
    status: 'IN_PROGRESS',
    artifact_refs: ['vercel.json', 'GET /api/health', '.github/workflows/'],
    known_limitations: [
      'Health checks and kill switches exist. Cost telemetry reports zero because no provider calls are made.',
    ],
  },
  {
    module_id: 'M13_EDGE_OPTIONAL_6STACK',
    name: 'AlphaBetaBots 6 Stack Edge Runtime',
    version: '0.0.0',
    status: 'DEFERRED',
    artifact_refs: [],
    known_limitations: ['Explicitly not a launch dependency per the decision register.'],
  },
  {
    module_id: 'M14_MASTER_HANDOFF',
    name: 'Master Build Handoff and Review Gate',
    version: '0.1.0',
    status: 'BLOCKED',
    artifact_refs: ['GET /api/modules', '/status'],
    known_limitations: [
      'Master review cannot pass: it requires two cloud providers, a real phone caller, and a real external adapter. None are present in this deployment.',
    ],
  },
];
