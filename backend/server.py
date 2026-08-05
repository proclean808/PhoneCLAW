"""
PlatFormula.ONE — Control-plane service (V1)

Persistence + policy + audit for the founder-assistant OS.

Deployment note: in production this service runs *on-device* (Termux Python
or bundled with the Android control-plane app). Nothing here reaches out to
a cloud reasoning provider. The same API surface is what a phone-local
FastAPI process serves; here we host it in the preview environment so the
Expo client can exercise the full loop.

Everything here is real:
- Capability registry with typed argument schemas
- Policy rules evaluated on every plan
- Plans / approvals / audit records persisted in Mongo
- No fabricated success. Server never claims execution happened —
  clients report execution *evidence* (stdout/stderr/exit/verification)
  after they actually call the Termux gateway.
"""

from fastapi import FastAPI, APIRouter, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime, timezone
from dotenv import load_dotenv
from pathlib import Path
import os
import uuid
import logging

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("platformula.control_plane")

MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]

client = AsyncIOMotorClient(MONGO_URL)
db = client[DB_NAME]

app = FastAPI(title="PlatFormula.ONE Control Plane", version="1.0.0")
api = APIRouter(prefix="/api")

# ---------------------------------------------------------------------------
# Utility
# ---------------------------------------------------------------------------

def _uid() -> str:
    return str(uuid.uuid4())

def _now() -> str:
    return datetime.now(timezone.utc).isoformat()

async def _upsert(coll: str, doc: Dict[str, Any], key: str = "id") -> None:
    await db[coll].update_one({key: doc[key]}, {"$set": doc}, upsert=True)

# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------

Verdict = Literal["success", "partial", "failed", "denied", "pending"]

class ArgSchema(BaseModel):
    name: str
    type: Literal["string", "path", "int", "bool", "enum"]
    required: bool = True
    enum: Optional[List[str]] = None
    description: str = ""

class Verification(BaseModel):
    kind: Literal["exit_code_zero", "file_exists", "path_glob", "stdout_regex", "http_ok"]
    args: Dict[str, Any] = Field(default_factory=dict)

class Capability(BaseModel):
    id: str  # e.g. "fs.list"
    label: str
    description: str
    executable: str  # binary or adapter identifier on the device
    args: List[ArgSchema] = Field(default_factory=list)
    requires_approval: bool = False
    default_cwd: Optional[str] = None
    timeout_ms: int = 15000
    verifications: List[Verification] = Field(default_factory=list)
    health_check: Optional[Dict[str, Any]] = None  # e.g. {"kind":"which","target":"ls"}
    tags: List[str] = Field(default_factory=list)

class PolicyRule(BaseModel):
    id: str = Field(default_factory=_uid)
    match_capability: str  # regex-ish glob e.g. "fs.*"
    effect: Literal["allow", "deny", "require_approval"]
    reason: str
    priority: int = 100  # lower = higher priority

class Persona(BaseModel):
    id: str = Field(default_factory=_uid)
    label: str
    number_pattern: str  # regex
    greeting: str
    auto_answer: bool = False
    can_execute: bool = False

class PlanStep(BaseModel):
    capability_id: str
    args: Dict[str, Any]
    cwd: Optional[str] = None
    timeout_ms: Optional[int] = None

class Plan(BaseModel):
    id: str = Field(default_factory=_uid)
    transcript: str
    intent: str
    reasoning_source: Literal["llama_local", "rule_based", "manual"] = "rule_based"
    steps: List[PlanStep]
    created_at: str = Field(default_factory=_now)

class PolicyDecision(BaseModel):
    capability_id: str
    effect: Literal["allow", "deny", "require_approval"]
    reason: str
    matched_rule_id: Optional[str] = None

class PolicyEvaluation(BaseModel):
    plan_id: str
    decisions: List[PolicyDecision]
    overall: Literal["allow", "deny", "require_approval"]

class RemoteDisclosure(BaseModel):
    """What actually leaves the device, shown to the owner before they approve.

    Phase 1A item 3. An approval for a remote model is not a generic yes — the
    owner sees the provider, the destination, what is transmitted and the cost
    ceiling. Approving one run never implies standing consent.
    """

    adapter_id: str
    model: Optional[str] = None
    endpoint: Optional[str] = None
    # Byte count and a truncated preview of the outbound prompt. The full
    # payload lives in the audit record, not here.
    payload_bytes: int = 0
    payload_preview: str = ""
    attachments: List[str] = Field(default_factory=list)
    data_leaves_device: bool = True


class CostAuthorization(BaseModel):
    """The spend the owner is authorizing for one run."""

    estimated_cost_usd: float = 0.0
    max_cost_usd: Optional[float] = None      # hard ceiling; run blocks if exceeded
    estimated_tokens_in: Optional[int] = None
    estimated_tokens_out: Optional[int] = None
    currency: str = "USD"
    basis: str = ""                           # how the estimate was derived


class Approval(BaseModel):
    id: str = Field(default_factory=_uid)
    plan_id: str
    step_index: int
    capability_id: str
    args: Dict[str, Any]
    reason: str
    created_at: str = Field(default_factory=_now)
    resolved_at: Optional[str] = None
    resolution: Optional[Literal["approved", "denied"]] = None
    # --- Phase 1A additions (all optional: V1 approvals predate them) ---
    approval_class: Literal["LOW_RISK", "DISCLOSURE", "COST", "HIGH_RISK"] = "LOW_RISK"
    disclosure: Optional[RemoteDisclosure] = None
    cost: Optional[CostAuthorization] = None
    run_id: Optional[str] = None
    command_id: Optional[str] = None

class ExecutionEvidence(BaseModel):
    """Client-reported evidence AFTER a real Termux gateway call.

    The full outbound `request_payload` and inbound `response_payload` are
    stored verbatim so the audit trail proves what actually crossed the
    wire — not just a summary. A trustworthy audit is the whole point.
    """
    exit_code: int
    stdout: str = ""
    stderr: str = ""
    duration_ms: int = 0
    artifacts: List[str] = Field(default_factory=list)
    verifications: List[Dict[str, Any]] = Field(default_factory=list)  # [{kind, passed, detail}]
    gateway_reachable: bool = True
    gateway_url: Optional[str] = None       # target URL the request was sent to
    request_payload: Optional[Dict[str, Any]] = None   # full outbound wire body (auth_token redacted)
    response_payload: Optional[Dict[str, Any]] = None  # full inbound wire body

class AuditRecord(BaseModel):
    id: str = Field(default_factory=_uid)
    kind: Literal["execution", "call", "message", "policy_denial", "system"]
    plan_id: Optional[str] = None
    capability_id: Optional[str] = None
    args: Optional[Dict[str, Any]] = None
    verdict: Verdict
    summary: str
    evidence: Optional[ExecutionEvidence] = None
    persona_id: Optional[str] = None
    started_at: str = Field(default_factory=_now)
    completed_at: Optional[str] = None
    tags: List[str] = Field(default_factory=list)

# ---------------------------------------------------------------------------
# Seed data (idempotent)
# ---------------------------------------------------------------------------

SEED_CAPABILITIES: List[Capability] = [
    Capability(
        id="fs.list",
        label="List directory",
        description="Enumerate entries in an approved workspace directory.",
        executable="ls",
        args=[ArgSchema(name="path", type="path", description="Directory to list")],
        default_cwd="~/workspace",
        verifications=[Verification(kind="exit_code_zero")],
        health_check={"kind": "which", "target": "ls"},
        tags=["read", "fs", "local"],
    ),
    Capability(
        id="fs.read",
        label="Read file",
        description="Read a text file from an approved workspace.",
        executable="cat",
        args=[ArgSchema(name="path", type="path", description="File to read")],
        verifications=[Verification(kind="exit_code_zero"),
                       Verification(kind="file_exists", args={"path_arg": "path"})],
        health_check={"kind": "which", "target": "cat"},
        tags=["read", "fs", "local"],
    ),
    Capability(
        id="fs.write",
        label="Write file",
        description="Create or overwrite a file in an approved workspace.",
        executable="tee",
        args=[ArgSchema(name="path", type="path"),
              ArgSchema(name="content", type="string")],
        requires_approval=True,
        verifications=[Verification(kind="exit_code_zero"),
                       Verification(kind="file_exists", args={"path_arg": "path"})],
        health_check={"kind": "which", "target": "tee"},
        tags=["write", "fs"],
    ),
    Capability(
        id="git.status",
        label="Git status",
        description="Report working-tree state of a repo.",
        executable="git",
        args=[ArgSchema(name="repo", type="path")],
        verifications=[Verification(kind="exit_code_zero")],
        health_check={"kind": "which", "target": "git"},
        tags=["read", "vcs", "local"],
    ),
    Capability(
        id="service.health",
        label="Service health check",
        description="Probe an approved local service over HTTP.",
        executable="curl",
        args=[ArgSchema(name="url", type="string")],
        verifications=[Verification(kind="http_ok", args={"url_arg": "url"})],
        health_check={"kind": "which", "target": "curl"},
        tags=["read", "net", "local"],
    ),
    Capability(
        id="proc.uptime",
        label="Device uptime",
        description="Report device uptime and load.",
        executable="uptime",
        args=[],
        verifications=[Verification(kind="exit_code_zero"),
                       Verification(kind="stdout_regex", args={"pattern": r"load average"})],
        health_check={"kind": "which", "target": "uptime"},
        tags=["read", "diag", "local"],
    ),
    Capability(
        id="pkg.install",
        label="Install package",
        description="Install a Termux package. Never runs without explicit approval.",
        executable="pkg",
        args=[ArgSchema(name="name", type="string")],
        requires_approval=True,
        verifications=[Verification(kind="exit_code_zero")],
        health_check={"kind": "which", "target": "pkg"},
        tags=["write", "pkg", "risk"],
    ),
    Capability(
        id="net.expose",
        label="Expose network service",
        description="Bind a port publicly. High-risk; explicit approval required.",
        executable="socat",
        args=[ArgSchema(name="port", type="int"),
              ArgSchema(name="target", type="string")],
        requires_approval=True,
        verifications=[Verification(kind="exit_code_zero")],
        health_check={"kind": "which", "target": "socat"},
        tags=["write", "net", "risk"],
    ),
    Capability(
        id="reasoning.plan",
        label="Local reasoning",
        description="Ask the local llama.cpp server to produce a structured plan.",
        executable="llama-server",
        args=[ArgSchema(name="prompt", type="string")],
        verifications=[],
        health_check={"kind": "http", "target": "/health"},
        tags=["reasoning", "local"],
    ),
    # Phase 1A: remote model invocation is a capability like any other, so it
    # inherits the existing registry, policy gate and approvals queue rather
    # than getting a side channel. It is NOT the default reasoning path —
    # `reasoning.plan` above stays local and stays default.
    Capability(
        id="model.invoke",
        label="Remote model invocation",
        description=(
            "Send a prompt to an explicitly configured remote model adapter. "
            "Leaves the device. Requires disclosure and cost approval."
        ),
        executable="hub.model_adapter",
        args=[
            ArgSchema(name="adapter_id", type="string",
                      description="Adapter id, e.g. anthropic / openai / gemini"),
            ArgSchema(name="model", type="string", required=False,
                      description="Provider-specific model id"),
            ArgSchema(name="prompt", type="string"),
        ],
        requires_approval=True,
        verifications=[],
        health_check={"kind": "adapter", "target": "enabled"},
        tags=["reasoning", "remote", "risk"],
    ),
]

SEED_POLICY: List[PolicyRule] = [
    PolicyRule(id="pol-deny-net-expose", match_capability="net.expose", effect="deny",
               reason="Exposing network services is disabled by default.", priority=10),
    PolicyRule(id="pol-approve-writes", match_capability="fs.write", effect="require_approval",
               reason="Filesystem writes require explicit owner approval.", priority=20),
    PolicyRule(id="pol-approve-pkg", match_capability="pkg.install", effect="require_approval",
               reason="Package installs require explicit owner approval.", priority=20),
    PolicyRule(id="pol-allow-read", match_capability="fs.*", effect="allow",
               reason="Read-only fs operations are permitted in workspace.", priority=100),
    PolicyRule(id="pol-allow-diag", match_capability="proc.*", effect="allow",
               reason="Diagnostics are read-only.", priority=100),
    PolicyRule(id="pol-allow-vcs-read", match_capability="git.status", effect="allow",
               reason="Read-only VCS status is permitted.", priority=100),
    PolicyRule(id="pol-allow-service-health", match_capability="service.health", effect="allow",
               reason="Health checks are read-only.", priority=100),
    PolicyRule(id="pol-allow-reasoning", match_capability="reasoning.*", effect="allow",
               reason="Local reasoning stays on-device.", priority=100),
    # Remote inference always stops at the approvals queue. Priority 20 puts it
    # ahead of any broad allow rule someone adds later.
    PolicyRule(id="pol-approve-model-invoke", match_capability="model.invoke",
               effect="require_approval",
               reason="Remote model invocation leaves the device — owner must "
                      "approve disclosure and cost.",
               priority=20),
]

SEED_PERSONAS: List[Persona] = [
    Persona(id="persona-owner", label="Owner",
            number_pattern=r"^SELF$",
            greeting="Owner recognized. What do you need?",
            auto_answer=True, can_execute=True),
    Persona(id="persona-known", label="Known contact",
            number_pattern=r"^\+\d{7,15}$",
            greeting="Hi — the assistant is on for {name}. I can take a message or route the call.",
            auto_answer=True, can_execute=False),
    Persona(id="persona-unknown", label="Unknown",
            number_pattern=r"^UNKNOWN$",
            greeting="This line is assistant-screened. State your name and reason for calling.",
            auto_answer=True, can_execute=False),
]

async def seed():
    for c in SEED_CAPABILITIES:
        await _upsert("capabilities", c.model_dump())
    for r in SEED_POLICY:
        await _upsert("policy_rules", r.model_dump())
    for p in SEED_PERSONAS:
        await _upsert("personas", p.model_dump())
    log.info("Seeded capabilities=%d rules=%d personas=%d",
             len(SEED_CAPABILITIES), len(SEED_POLICY), len(SEED_PERSONAS))

# ---------------------------------------------------------------------------
# Policy engine
# ---------------------------------------------------------------------------

import re

def _match(pattern: str, capability_id: str) -> bool:
    # Simple "fs.*" style glob.
    regex = "^" + re.escape(pattern).replace(r"\*", r"[^\s]*") + "$"
    return re.match(regex, capability_id) is not None

async def _rules_sorted() -> List[PolicyRule]:
    docs = await db.policy_rules.find({}, {"_id": 0}).to_list(1000)
    rules = [PolicyRule(**d) for d in docs]
    return sorted(rules, key=lambda r: r.priority)

async def evaluate_capability(capability_id: str, requires_approval: bool) -> PolicyDecision:
    rules = await _rules_sorted()
    for r in rules:
        if _match(r.match_capability, capability_id):
            return PolicyDecision(capability_id=capability_id, effect=r.effect,
                                  reason=r.reason, matched_rule_id=r.id)
    # Default deny — no matching rule means we don't know it's safe.
    return PolicyDecision(capability_id=capability_id, effect="deny",
                          reason="No matching policy rule — default deny.")

# ---------------------------------------------------------------------------
# Rule-based intent parser (labeled as such, never called "AI")
# ---------------------------------------------------------------------------

INTENT_PATTERNS = [
    (re.compile(r"\b(list|show|ls)\b.*\b(files?|dir(ectory)?)\b(?:\s+(?:in|at)\s+(?P<path>\S+))?", re.I),
     "fs.list", lambda m: {"path": m.group("path") or "."}),
    (re.compile(r"\b(read|cat|open)\s+(file\s+)?(?P<path>\S+)", re.I),
     "fs.read", lambda m: {"path": m.group("path")}),
    (re.compile(r"\b(write|save)\s+.*\s+to\s+(?P<path>\S+)", re.I),
     "fs.write", lambda m: {"path": m.group("path"), "content": ""}),
    (re.compile(r"\b(git\s+status|working\s+tree)\b(?:\s+(?:in|at|for)\s+(?P<repo>\S+))?", re.I),
     "git.status", lambda m: {"repo": m.group("repo") or "."}),
    (re.compile(r"\b(uptime|load\s+average|how\s+long)\b", re.I),
     "proc.uptime", lambda m: {}),
    (re.compile(r"\b(health|ping|check)\s+(?P<url>https?://\S+)", re.I),
     "service.health", lambda m: {"url": m.group("url")}),
    (re.compile(r"\binstall\s+(package\s+)?(?P<name>\S+)", re.I),
     "pkg.install", lambda m: {"name": m.group("name")}),
    (re.compile(r"\bexpose\s+port\s+(?P<port>\d+)\s+to\s+(?P<target>\S+)", re.I),
     "net.expose", lambda m: {"port": int(m.group("port")), "target": m.group("target")}),
]

def rule_based_intent(transcript: str) -> Optional[PlanStep]:
    for regex, cap, argf in INTENT_PATTERNS:
        m = regex.search(transcript)
        if m:
            return PlanStep(capability_id=cap, args=argf(m))
    return None

# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@api.get("/")
async def root():
    return {"service": "platformula.control_plane", "version": "1.0.0", "now": _now()}

@api.get("/health")
async def health():
    try:
        await db.command("ping")
        return {"ok": True, "mongo": "reachable", "at": _now()}
    except Exception as e:
        return {"ok": False, "mongo": str(e), "at": _now()}

# --- capabilities ---
@api.get("/capabilities", response_model=List[Capability])
async def list_capabilities():
    docs = await db.capabilities.find({}, {"_id": 0}).to_list(1000)
    return [Capability(**d) for d in docs]

@api.get("/capabilities/{cap_id}", response_model=Capability)
async def get_capability(cap_id: str):
    doc = await db.capabilities.find_one({"id": cap_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Capability not found")
    return Capability(**doc)

# --- policy ---
@api.get("/policy/rules", response_model=List[PolicyRule])
async def list_rules():
    return await _rules_sorted()

class EvaluateRequest(BaseModel):
    plan: Plan

@api.post("/policy/evaluate", response_model=PolicyEvaluation)
async def evaluate_plan(req: EvaluateRequest):
    decisions: List[PolicyDecision] = []
    for step in req.plan.steps:
        cap = await db.capabilities.find_one({"id": step.capability_id}, {"_id": 0})
        if not cap:
            decisions.append(PolicyDecision(capability_id=step.capability_id, effect="deny",
                                            reason="Unknown capability."))
            continue
        d = await evaluate_capability(step.capability_id, cap.get("requires_approval", False))
        # A capability marked requires_approval upgrades an "allow" to "require_approval".
        if d.effect == "allow" and cap.get("requires_approval"):
            d = PolicyDecision(capability_id=step.capability_id, effect="require_approval",
                               reason=f"{d.reason} Capability itself requires approval.",
                               matched_rule_id=d.matched_rule_id)
        decisions.append(d)
    if any(d.effect == "deny" for d in decisions):
        overall = "deny"
    elif any(d.effect == "require_approval" for d in decisions):
        overall = "require_approval"
    else:
        overall = "allow"
    return PolicyEvaluation(plan_id=req.plan.id, decisions=decisions, overall=overall)

# --- planning ---
class PlanRequest(BaseModel):
    transcript: str
    reasoning_source: Literal["llama_local", "rule_based", "manual"] = "rule_based"
    # Client may pass a plan directly (from llama_local) — we still validate.
    steps: Optional[List[PlanStep]] = None
    intent_override: Optional[str] = None

@api.post("/plans", response_model=Plan)
async def create_plan(req: PlanRequest):
    steps = req.steps
    intent = req.intent_override or ""
    if not steps:
        step = rule_based_intent(req.transcript)
        if not step:
            raise HTTPException(422, "Rule-based parser could not extract an intent. "
                                     "Attach steps explicitly or configure local reasoning.")
        steps = [step]
        intent = intent or f"rule_based:{step.capability_id}"
    # Validate every step against the registry
    for s in steps:
        cap = await db.capabilities.find_one({"id": s.capability_id}, {"_id": 0})
        if not cap:
            raise HTTPException(422, f"Unknown capability: {s.capability_id}")
    plan = Plan(transcript=req.transcript, intent=intent, reasoning_source=req.reasoning_source, steps=steps)
    await db.plans.insert_one(plan.model_dump())
    return plan

@api.get("/plans/{plan_id}", response_model=Plan)
async def get_plan(plan_id: str):
    doc = await db.plans.find_one({"id": plan_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Plan not found")
    return Plan(**doc)

# --- approvals ---
class CreateApprovalRequest(BaseModel):
    plan_id: str
    step_index: int
    capability_id: str
    args: Dict[str, Any]
    reason: str
    approval_class: Literal["LOW_RISK", "DISCLOSURE", "COST", "HIGH_RISK"] = "LOW_RISK"
    disclosure: Optional[RemoteDisclosure] = None
    cost: Optional[CostAuthorization] = None
    run_id: Optional[str] = None
    command_id: Optional[str] = None

@api.post("/approvals", response_model=Approval)
async def create_approval(req: CreateApprovalRequest):
    ap = Approval(**req.model_dump())
    # A remote-model approval without a disclosure would ask the owner to
    # consent to something they cannot see. Refuse to create one.
    if ap.capability_id == "model.invoke" and ap.disclosure is None:
        raise HTTPException(
            422,
            "model.invoke approvals require a `disclosure` describing what "
            "leaves the device.",
        )
    await db.approvals.insert_one(ap.model_dump())
    return ap

@api.get("/approvals", response_model=List[Approval])
async def list_approvals(pending: bool = True):
    q = {"resolution": None} if pending else {}
    docs = await db.approvals.find(q, {"_id": 0}).sort("created_at", -1).to_list(200)
    return [Approval(**d) for d in docs]

class ResolveApprovalRequest(BaseModel):
    resolution: Literal["approved", "denied"]

@api.post("/approvals/{approval_id}", response_model=Approval)
async def resolve_approval(approval_id: str, req: ResolveApprovalRequest):
    doc = await db.approvals.find_one({"id": approval_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Approval not found")
    doc["resolution"] = req.resolution
    doc["resolved_at"] = _now()
    await db.approvals.update_one({"id": approval_id}, {"$set": doc})
    return Approval(**doc)

# --- audit ---
class AuditCreate(BaseModel):
    kind: Literal["execution", "call", "message", "policy_denial", "system"]
    plan_id: Optional[str] = None
    capability_id: Optional[str] = None
    args: Optional[Dict[str, Any]] = None
    verdict: Verdict
    summary: str
    evidence: Optional[ExecutionEvidence] = None
    persona_id: Optional[str] = None
    completed_at: Optional[str] = None
    tags: List[str] = Field(default_factory=list)

@api.post("/audit", response_model=AuditRecord)
async def create_audit(req: AuditCreate):
    rec = AuditRecord(**req.model_dump())
    await db.audit.insert_one(rec.model_dump())
    return rec

@api.get("/audit", response_model=List[AuditRecord])
async def list_audit(limit: int = 100):
    docs = await db.audit.find({}, {"_id": 0}).sort("started_at", -1).to_list(limit)
    return [AuditRecord(**d) for d in docs]

@api.get("/audit/{rec_id}", response_model=AuditRecord)
async def get_audit(rec_id: str):
    doc = await db.audit.find_one({"id": rec_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Audit record not found")
    return AuditRecord(**doc)

# --- personas ---
@api.get("/personas", response_model=List[Persona])
async def list_personas():
    docs = await db.personas.find({}, {"_id": 0}).to_list(100)
    return [Persona(**d) for d in docs]

class PersonaCreate(BaseModel):
    label: str
    number_pattern: str
    greeting: str
    auto_answer: bool = False
    can_execute: bool = False

class PersonaUpdate(BaseModel):
    label: Optional[str] = None
    number_pattern: Optional[str] = None
    greeting: Optional[str] = None
    auto_answer: Optional[bool] = None
    can_execute: Optional[bool] = None

@api.post("/personas", response_model=Persona)
async def create_persona(req: PersonaCreate):
    p = Persona(**req.model_dump())
    await db.personas.insert_one(p.model_dump())
    return p

@api.patch("/personas/{persona_id}", response_model=Persona)
async def update_persona(persona_id: str, req: PersonaUpdate):
    doc = await db.personas.find_one({"id": persona_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Persona not found")
    patch = {k: v for k, v in req.model_dump().items() if v is not None}
    if patch:
        await db.personas.update_one({"id": persona_id}, {"$set": patch})
        doc.update(patch)
    return Persona(**doc)

@api.delete("/personas/{persona_id}")
async def delete_persona(persona_id: str):
    res = await db.personas.delete_one({"id": persona_id})
    if res.deleted_count == 0:
        raise HTTPException(404, "Persona not found")
    return {"ok": True, "deleted": persona_id}

# ---------------------------------------------------------------------------
# Command hub (Phase 1A) — adrs/0001-multi-chat-command-hub.md
# ---------------------------------------------------------------------------
# Multi-model orchestration contracts layered onto the V1 control plane. The
# local planner remains the default reasoning path: nothing below runs unless a
# HubCommand explicitly names models, every remote adapter stays disabled until
# individually configured, and no provider is ever substituted for another.

import json as _json

from fastapi.responses import StreamingResponse

from hub import versioning as hub_versioning
from hub.adapters import AdapterRegistry
from hub.contracts import HubCommand, HubEvent
from hub.orchestrator import Orchestrator

_registry = AdapterRegistry()
_orchestrator = Orchestrator(registry=_registry)


class AdapterStatus(BaseModel):
    adapter_id: str
    enabled: bool
    remote: bool
    models: List[str]
    detail: str


@api.get("/hub/adapters", response_model=List[AdapterStatus])
async def list_adapters():
    """Every known adapter and whether it is individually configured.

    Registration is not enablement — a remote adapter reports enabled=false
    until its credential env var is set.
    """
    out: List[AdapterStatus] = []
    for a in _registry.all():
        h = a.health()
        caps = a.capabilities()
        out.append(AdapterStatus(adapter_id=a.id, enabled=h.enabled, remote=a.remote,
                                 models=caps.models, detail=h.detail))
    return out


async def _persist_event(ev: HubEvent) -> None:
    await db.hub_events.insert_one(ev.model_dump())


@api.post("/hub/commands")
async def dispatch_command(request: Request):
    """Dispatch a HubCommand, streaming HubEvents as newline-delimited JSON.

    The raw body is gated for wire-contract compatibility BEFORE it is
    deserialized into a HubCommand — an unversioned payload, an unsupported
    major, or an unknown security enum never becomes an execution object. The
    body is read as a dict for exactly that reason; letting FastAPI construct
    the model directly would skip the gate.

    Every event is persisted as it is emitted, so an interrupted stream still
    leaves a complete graph — including the raw per-model branches.
    """
    raw = await request.json()
    if not isinstance(raw, dict):
        raise HTTPException(422, "body must be a JSON object")
    try:
        negotiation = hub_versioning.gate(raw, model=HubCommand)
    except hub_versioning.SchemaRejected as e:
        raise HTTPException(422, f"{type(e).__name__}: {e}")

    # Unknown fields from a newer minor are dropped rather than read: an
    # ignored field cannot be authoritative.
    known = {k: v for k, v in raw.items() if k in HubCommand.model_fields}
    try:
        command = HubCommand(**known)
    except Exception as e:
        raise HTTPException(422, f"invalid HubCommand: {e}")

    if negotiation.unknown_informational:
        log.info("hub command %s carried %d unknown informational value(s)",
                 command.command_id, len(negotiation.unknown_informational))

    try:
        _registry.resolve(command.models)
    except Exception as e:
        raise HTTPException(422, str(e))

    async def gen():
        async for ev in _orchestrator.dispatch(command):
            await _persist_event(ev)
            yield _json.dumps(ev.model_dump(), default=str) + "\n"

    return StreamingResponse(gen(), media_type="application/x-ndjson")


class RunSummary(BaseModel):
    run_id: str
    cancelled: bool
    event_count: int
    branches: List[Dict[str, Any]]
    resolved: Optional[bool] = None
    blocked_reason: Optional[str] = None
    detail: str = ""


@api.get("/hub/runs/{run_id}", response_model=RunSummary)
async def get_run(run_id: str):
    run = _orchestrator.get_run(run_id)
    if not run:
        raise HTTPException(404, "Run not found")
    arb = run.arbitration
    return RunSummary(
        run_id=run.run_id,
        cancelled=run.cancelled,
        event_count=len(run.events),
        branches=[
            {"branch_id": b.branch_id, "model": b.model.key(), "ok": b.ok,
             "error": b.error, "blocked_reason": b.blocked_reason}
            for b in run.branches.values()
        ],
        resolved=arb.resolved if arb else None,
        blocked_reason=arb.blocked_reason if arb else None,
        detail=arb.detail if arb else "",
    )


@api.post("/hub/runs/{run_id}/cancel")
async def cancel_run(run_id: str):
    ok = await _orchestrator.cancel(run_id)
    if not ok:
        raise HTTPException(409, "Run is not cancellable (unknown or already finished)")
    return {"ok": True, "run_id": run_id, "cancelled": True}


@api.get("/hub/events", response_model=List[HubEvent])
async def list_hub_events(thread_id: Optional[str] = None, run_id: Optional[str] = None,
                          limit: int = 200):
    """The conversation graph. Raw per-model branches are never collapsed."""
    q: Dict[str, Any] = {}
    if thread_id:
        q["thread_id"] = thread_id
    if run_id:
        q["run_id"] = run_id
    docs = await db.hub_events.find(q, {"_id": 0}).sort("created_at", 1).to_list(limit)
    return [HubEvent(**d) for d in docs]


@api.get("/hub/events/{event_id}/verify")
async def verify_hub_event(event_id: str):
    """Re-derive an event's hash. Detects after-the-fact payload edits."""
    doc = await db.hub_events.find_one({"id": event_id}, {"_id": 0}) or \
          await db.hub_events.find_one({"event_id": event_id}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Event not found")
    ev = HubEvent(**doc)
    return {"event_id": ev.event_id, "stored_hash": ev.hash,
            "computed_hash": ev.compute_hash(), "intact": ev.verify_hash()}


# ---------------------------------------------------------------------------
# Preview-only PROXY endpoints for the local reference services
# ---------------------------------------------------------------------------
# In production the S26 app talks directly to Termux (127.0.0.1:8788) and to
# llama-server (127.0.0.1:8080) — no proxy in the loop. In this preview the
# app runs in a browser which cannot reach the container's localhost due to
# mixed-content and cross-origin restrictions. To let the app prove real
# round-trips against the reference implementations running inside this
# container, we forward /api/gateway and /api/llama transparently. The auth
# token, payload, and response are passed through verbatim; nothing here
# validates auth — the gateway itself does.

import httpx

GATEWAY_LOCAL = os.environ.get("PF1_GATEWAY_LOCAL", "http://127.0.0.1:8788")
LLAMA_LOCAL   = os.environ.get("PF1_LLAMA_LOCAL",   "http://127.0.0.1:8081")

async def _forward(request_body: bytes, target: str, path: str,
                   headers: Dict[str, str], method: str = "POST") -> Dict[str, Any]:
    url = f"{target.rstrip('/')}{path}"
    async with httpx.AsyncClient(timeout=60.0) as h:
        try:
            if method == "GET":
                r = await h.get(url, headers=headers)
            else:
                r = await h.request(method, url, headers=headers, content=request_body)
        except Exception as e:
            return {"__proxy_error__": f"{type(e).__name__}: {e}", "status": 599}
    return {
        "status": r.status_code,
        "headers": dict(r.headers),
        "body": r.text,
    }

@api.api_route("/gateway/{path:path}", methods=["GET", "POST"])
async def gateway_proxy(path: str, request: Request):
    """Transparent proxy → local Termux gateway. Auth is enforced by the gateway."""
    method = request.method
    body = await request.body()
    headers = {k: v for k, v in request.headers.items() if k.lower() in ("authorization", "content-type", "accept")}
    forwarded = await _forward(body, GATEWAY_LOCAL, f"/{path}", headers, method=method)
    if "__proxy_error__" in forwarded:
        return Response(content=f'{{"detail":"proxy_error: {forwarded["__proxy_error__"]}"}}',
                        status_code=502, media_type="application/json")
    return Response(content=forwarded["body"], status_code=forwarded["status"],
                    media_type=forwarded["headers"].get("content-type", "application/json"))

@api.api_route("/llama/{path:path}", methods=["GET", "POST"])
async def llama_proxy(path: str, request: Request):
    """Transparent proxy → local llama-server."""
    method = request.method
    body = await request.body()
    headers = {k: v for k, v in request.headers.items() if k.lower() in ("authorization", "content-type", "accept")}
    forwarded = await _forward(body, LLAMA_LOCAL, f"/{path}", headers, method=method)
    if "__proxy_error__" in forwarded:
        return Response(content=f'{{"detail":"proxy_error: {forwarded["__proxy_error__"]}"}}',
                        status_code=502, media_type="application/json")
    return Response(content=forwarded["body"], status_code=forwarded["status"],
                    media_type=forwarded["headers"].get("content-type", "application/json"))

# --- diagnostics: a real end-to-end summary for the UI ---
class ControlPlaneStatus(BaseModel):
    ok: bool
    mongo_reachable: bool
    capabilities: int
    rules: int
    personas: int
    open_approvals: int
    audit_records: int
    at: str

@api.get("/status/control-plane", response_model=ControlPlaneStatus)
async def control_plane_status():
    mongo_ok = True
    try:
        await db.command("ping")
    except Exception:
        mongo_ok = False
    return ControlPlaneStatus(
        ok=mongo_ok,
        mongo_reachable=mongo_ok,
        capabilities=await db.capabilities.count_documents({}),
        rules=await db.policy_rules.count_documents({}),
        personas=await db.personas.count_documents({}),
        open_approvals=await db.approvals.count_documents({"resolution": None}),
        audit_records=await db.audit.count_documents({}),
        at=_now(),
    )

# ---------------------------------------------------------------------------
# App wiring
# ---------------------------------------------------------------------------

app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.on_event("startup")
async def _startup():
    await seed()

@app.on_event("shutdown")
async def _shutdown():
    client.close()
