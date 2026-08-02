// PlatFormula.ONE — Control-plane HTTP client.
// Talks to the FastAPI service at EXPO_PUBLIC_BACKEND_URL under /api.
// In production this same client points at the on-device control-plane process.

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL;

if (!BASE) {
  // Fail fast — we never hardcode URLs.
  console.warn("[control-plane] EXPO_PUBLIC_BACKEND_URL is not set");
}

type Json = Record<string, unknown> | unknown[];

// The control plane requires the owner token on everything except liveness
// and status. Cached because it is read from the secure keystore on every
// request otherwise, and the assistant issues several per command.
let cachedControlToken: string | null = null;

export function resetControlTokenCache() {
  cachedControlToken = null;
}

async function controlToken(): Promise<string> {
  if (cachedControlToken !== null) return cachedControlToken;
  // Imported lazily: config reads from storage, and pulling it in at module
  // scope drags the native keystore into contexts that only want the types.
  const { config } = await import("@/src/state/config");
  cachedControlToken = await config.getControlToken().catch(() => "");
  return cachedControlToken;
}

async function request<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = `${BASE}/api${path}`;
  const token = await controlToken();
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) {
    const detail = body?.detail ?? res.statusText;
    throw new Error(`[${res.status}] ${detail}`);
  }
  return body as T;
}

// ---- types (kept in sync with backend server.py) -------------------------

export type Verdict = "success" | "partial" | "failed" | "denied" | "pending";

export interface ArgSchema {
  name: string;
  type: "string" | "path" | "int" | "bool" | "enum";
  required: boolean;
  enum?: string[];
  description: string;
}

export interface Verification {
  kind: "exit_code_zero" | "file_exists" | "path_glob" | "stdout_regex" | "http_ok";
  args: Record<string, unknown>;
}

export interface Capability {
  id: string;
  label: string;
  description: string;
  executable: string;
  args: ArgSchema[];
  requires_approval: boolean;
  default_cwd?: string;
  timeout_ms: number;
  verifications: Verification[];
  health_check?: Record<string, unknown>;
  tags: string[];
}

export interface PolicyRule {
  id: string;
  match_capability: string;
  effect: "allow" | "deny" | "require_approval";
  reason: string;
  priority: number;
}

export interface Persona {
  id: string;
  label: string;
  number_pattern: string;
  greeting: string;
  auto_answer: boolean;
  can_execute: boolean;
}

export interface PlanStep {
  capability_id: string;
  args: Record<string, unknown>;
  cwd?: string;
  timeout_ms?: number;
}

export interface Plan {
  id: string;
  transcript: string;
  intent: string;
  reasoning_source: "llama_local" | "rule_based" | "manual";
  steps: PlanStep[];
  created_at: string;
}

export interface PolicyDecision {
  capability_id: string;
  effect: "allow" | "deny" | "require_approval";
  reason: string;
  matched_rule_id?: string;
}

export interface PolicyEvaluation {
  plan_id: string;
  decisions: PolicyDecision[];
  overall: "allow" | "deny" | "require_approval";
}

export interface Approval {
  id: string;
  plan_id: string;
  step_index: number;
  capability_id: string;
  args: Record<string, unknown>;
  reason: string;
  created_at: string;
  resolved_at?: string;
  resolution?: "approved" | "denied";
}

export interface ExecutionEvidence {
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  artifacts: string[];
  verifications: { kind: string; passed: boolean; detail: string }[];
  gateway_reachable: boolean;
  gateway_url?: string;
  request_payload?: Record<string, unknown>;
  response_payload?: Record<string, unknown>;
}

export interface AuditRecord {
  id: string;
  kind: "execution" | "call" | "message" | "policy_denial" | "system";
  plan_id?: string;
  capability_id?: string;
  args?: Record<string, unknown>;
  verdict: Verdict;
  summary: string;
  evidence?: ExecutionEvidence;
  persona_id?: string;
  started_at: string;
  completed_at?: string;
  tags: string[];
}

export interface Skill {
  id: string;
  /** Agent Skills `name`: lowercase-hyphen, matches the folder on disk. */
  slug: string;
  title: string;
  /** Agent Skills `description` — what agents match on to load the skill. */
  description: string;
  body: string;
  tags: string[];
  source_agent: string;
  provenance: string;
  revision: number;
  checksum: string;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
  used_count: number;
  last_used_at?: string | null;
}

export interface MemoryStatus {
  skills_total: number;
  skills_active: number;
  revisions: number;
  memory_dir: string;
  memory_dir_exists: boolean;
  files: number;
  /** Conflict copies left by the sync client; these need a human. */
  conflict_files: string[];
  /** Replicated folders detected on this machine — advisory only. */
  detected_sync_roots: string[];
  configured: boolean;
  at: string;
}

export interface SyncAction {
  slug: string;
  action: string;
  detail: string;
  local_revision?: number | null;
  remote_revision?: number | null;
}

export interface SyncReport {
  remote: string;
  dry_run: boolean;
  summary: string;
  conflicts: number;
  conflict_files: string[];
  errors: string[];
  actions: SyncAction[];
}

export interface ControlPlaneStatus {
  ok: boolean;
  storage_backend: string;
  storage_reachable: boolean;
  /** @deprecated superseded by storage_reachable; kept while older builds read it. */
  mongo_reachable: boolean;
  capabilities: number;
  rules: number;
  personas: number;
  open_approvals: number;
  audit_records: number;
  at: string;
}

// ---- routes --------------------------------------------------------------

export const api = {
  root: () => request<Json>(""),
  status: () => request<ControlPlaneStatus>("/status/control-plane"),

  listCapabilities: () => request<Capability[]>("/capabilities"),
  getCapability: (id: string) => request<Capability>(`/capabilities/${id}`),

  listRules: () => request<PolicyRule[]>("/policy/rules"),
  evaluate: (plan: Plan) =>
    request<PolicyEvaluation>("/policy/evaluate", {
      method: "POST",
      body: JSON.stringify({ plan }),
    }),

  createPlan: (input: {
    transcript: string;
    reasoning_source?: "llama_local" | "rule_based" | "manual";
    steps?: PlanStep[];
    intent_override?: string;
  }) =>
    request<Plan>("/plans", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  createApproval: (input: {
    plan_id: string;
    step_index: number;
    capability_id: string;
    args: Record<string, unknown>;
    reason: string;
  }) =>
    request<Approval>("/approvals", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  listApprovals: (pending = true) => request<Approval[]>(`/approvals?pending=${pending}`),
  resolveApproval: (id: string, resolution: "approved" | "denied") =>
    request<Approval>(`/approvals/${id}`, {
      method: "POST",
      body: JSON.stringify({ resolution }),
    }),

  createAudit: (rec: Omit<AuditRecord, "id" | "started_at">) =>
    request<AuditRecord>("/audit", { method: "POST", body: JSON.stringify(rec) }),
  listAudit: (limit = 100) => request<AuditRecord[]>(`/audit?limit=${limit}`),
  getAudit: (id: string) => request<AuditRecord>(`/audit/${id}`),

  listPersonas: () => request<Persona[]>("/personas"),

  // --- skills memory ---
  listSkills: (opts?: { q?: string; tag?: string; includeArchived?: boolean }) => {
    const p = new URLSearchParams();
    if (opts?.q) p.set("q", opts.q);
    if (opts?.tag) p.set("tag", opts.tag);
    if (opts?.includeArchived) p.set("include_archived", "true");
    const qs = p.toString();
    return request<Skill[]>(`/skills${qs ? `?${qs}` : ""}`);
  },
  getSkill: (ref: string) => request<Skill>(`/skills/${ref}`),
  createSkill: (input: {
    title: string; body?: string; description?: string; slug?: string; tags?: string[];
    source_agent?: string; provenance?: string;
  }) => request<Skill>("/skills", { method: "POST", body: JSON.stringify(input) }),
  updateSkill: (ref: string, input: {
    title?: string; body?: string; description?: string; tags?: string[];
    status?: "active" | "archived"; source_agent?: string; provenance?: string;
  }) => request<Skill>(`/skills/${ref}`, { method: "PATCH", body: JSON.stringify(input) }),

  markSkillUsed: (ref: string) =>
    request<Skill>(`/skills/${ref}/used`, { method: "POST" }),

  memoryStatus: () => request<MemoryStatus>("/memory/status"),
  syncMemory: (input?: {
    directory?: string;
    conflict_policy?: "manual" | "prefer_local" | "prefer_remote";
    dry_run?: boolean;
  }) => request<SyncReport>("/memory/sync", {
    method: "POST", body: JSON.stringify(input ?? {}),
  }),
};
