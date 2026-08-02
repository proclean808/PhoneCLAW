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
- Plans / approvals / audit records persisted via store.py (sqlite on-device,
  Mongo when MONGO_URL is configured)
- No fabricated success. Server never claims execution happened —
  clients report execution *evidence* (stdout/stderr/exit/verification)
  after they actually call the Termux gateway.
"""

from fastapi import FastAPI, APIRouter, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime, timezone
from dotenv import load_dotenv
from pathlib import Path
import os
import uuid
import logging

from store import get_store

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("platformula.control_plane")

# Persistence is pluggable so this same process runs in Termux on the phone
# (sqlite, no extra packages) and in a server deployment (Mongo). See store.py.
db = get_store()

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
    # Memory capabilities are executed by the control plane, not the Termux
    # gateway — they write to the skills store, not to a shell. They are the
    # mechanism by which memory actually evolves: without them every skill has
    # to be authored by hand through the API and the assistant never learns
    # anything from being told.
    Capability(
        id="memory.remember",
        label="Remember this",
        description="Record a durable fact or preference in the skills memory.",
        executable="control-plane",
        args=[ArgSchema(name="content", type="string", description="What to remember"),
              ArgSchema(name="title", type="string", required=False,
                        description="Optional name for the memory")],
        verifications=[],
        tags=["memory", "write", "local"],
    ),
    Capability(
        id="memory.forget",
        label="Forget this",
        description="Archive a skill so it stops informing plans. Reversible — "
                    "archived skills keep their history.",
        executable="control-plane",
        args=[ArgSchema(name="name", type="string", description="Which memory to archive")],
        verifications=[],
        tags=["memory", "write", "local"],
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
    # Remembering is allowed without a prompt: an assistant you must approve
    # every time it learns something will simply never learn anything. The
    # write is confined to the skills store, is versioned, and archiving is
    # reversible — so the blast radius is memory, not the device.
    PolicyRule(id="pol-allow-memory", match_capability="memory.*", effect="allow",
               reason="Memory writes stay in the skills store and are versioned.",
               priority=100),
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

def _unquote(s: str) -> str:
    """Drop one layer of surrounding quotes so `write "hello there" to x`
    stores `hello there` rather than the quotes as well."""
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        return s[1:-1]
    return s

INTENT_PATTERNS = [
    # Memory patterns come FIRST and deliberately so. "remember to read the
    # config file" is an instruction to record something, not to read a file —
    # if fs.read matched first the assistant would run the command instead of
    # learning the preference.
    (re.compile(r"^\s*(?:please\s+)?remember(?:\s+that|\s+to)?\s+(?P<content>.+)$", re.I),
     "memory.remember", lambda m: {"content": _unquote(m.group("content"))}),
    (re.compile(r"^\s*(?:from now on|going forward|always|note that)\s*[,:]?\s*(?P<content>.+)$", re.I),
     "memory.remember", lambda m: {"content": _unquote(m.group("content"))}),
    (re.compile(r"^\s*forget\s+(?:about\s+)?(?:the\s+)?(?P<name>.+)$", re.I),
     "memory.forget", lambda m: {"name": _unquote(m.group("name"))}),

    (re.compile(r"\b(list|show|ls)\b.*\b(files?|dir(ectory)?)\b(?:\s+(?:in|at)\s+(?P<path>\S+))?", re.I),
     "fs.list", lambda m: {"path": m.group("path") or "."}),
    (re.compile(r"\b(read|cat|open)\s+(file\s+)?(?P<path>\S+)", re.I),
     "fs.read", lambda m: {"path": m.group("path")}),
    # Capture what to write, not just where. Emitting content="" here produced
    # a plan that always died at the gateway's required-argument check, which
    # made fs.write unreachable from a spoken or typed command.
    (re.compile(r"\b(?:write|save)\s+(?P<content>.+?)\s+to\s+(?P<path>\S+)\s*$", re.I),
     "fs.write", lambda m: {"path": m.group("path"),
                            "content": _unquote(m.group("content"))}),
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
        return {"ok": True, "storage": db.backend, "storage_reachable": True, "at": _now()}
    except Exception as e:
        return {"ok": False, "storage": db.backend, "storage_reachable": False,
                "error": str(e), "at": _now()}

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

@api.post("/approvals", response_model=Approval)
async def create_approval(req: CreateApprovalRequest):
    ap = Approval(**req.model_dump())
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
# Skills memory
# ---------------------------------------------------------------------------
# The durable, evolving body of knowledge the assistant works from. It is kept
# deliberately separate from the audit trail: audit records are immutable
# history of what happened, skills are mutable understanding of how things
# should be done. Syncing to a shared folder makes the second one portable
# across tools without putting the first one anywhere.

from skills import (  # noqa: E402
    Skill, SkillRevision, slugify, checksum, summarise, to_markdown, from_markdown,
)
import memory_sync  # noqa: E402


async def _load_skills(include_archived: bool = False) -> List[Skill]:
    docs = await db.skills.find({}, {"_id": 0}).to_list(2000)
    out = [Skill(**d) for d in docs]
    if not include_archived:
        out = [s for s in out if s.status == "active"]
    return sorted(out, key=lambda s: s.updated_at, reverse=True)


async def _find_skill(ref: str) -> Optional[Skill]:
    """Look up by id first, then by slug — callers and other tools naturally
    reach for whichever they have."""
    doc = await db.skills.find_one({"id": ref}, {"_id": 0})
    if not doc:
        doc = await db.skills.find_one({"slug": ref}, {"_id": 0})
    return Skill(**doc) if doc else None


async def _snapshot(skill: Skill) -> None:
    # A metadata-only edit leaves revision and checksum untouched, and would
    # otherwise record the same state twice. History should show the writes
    # that changed something, not every call that touched the row.
    existing = await db.skill_revisions.find_one(
        {"skill_id": skill.id, "revision": skill.revision, "checksum": skill.checksum},
        {"_id": 0},
    )
    if existing:
        return
    rev = SkillRevision(
        skill_id=skill.id, slug=skill.slug, revision=skill.revision,
        title=skill.title, body=skill.body, checksum=skill.checksum,
        source_agent=skill.source_agent,
    )
    await db.skill_revisions.insert_one(rev.model_dump())


async def _save_skill(skill: Skill) -> None:
    await _upsert("skills", skill.model_dump())


class SkillCreate(BaseModel):
    title: str
    body: str = ""
    # The Agent Skills `description` — what other agents match on to decide
    # whether to load this skill. Derived from the body when omitted.
    description: Optional[str] = None
    slug: Optional[str] = None
    tags: List[str] = Field(default_factory=list)
    source_agent: str = "platformula"
    provenance: str = ""


class SkillUpdate(BaseModel):
    title: Optional[str] = None
    body: Optional[str] = None
    description: Optional[str] = None
    tags: Optional[List[str]] = None
    status: Optional[Literal["active", "archived"]] = None
    source_agent: Optional[str] = None
    provenance: Optional[str] = None


@api.get("/skills", response_model=List[Skill])
async def list_skills(include_archived: bool = False, q: str = "", tag: str = ""):
    skills = await _load_skills(include_archived=include_archived)
    if tag:
        skills = [s for s in skills if tag in s.tags]
    if q:
        needle = q.lower()
        skills = [s for s in skills
                  if needle in s.title.lower() or needle in s.body.lower()
                  or any(needle in t.lower() for t in s.tags)]
    return skills


@api.get("/skills/{ref}", response_model=Skill)
async def get_skill(ref: str):
    skill = await _find_skill(ref)
    if not skill:
        raise HTTPException(404, "Skill not found")
    return skill


@api.post("/skills", response_model=Skill)
async def create_skill(req: SkillCreate):
    slug = slugify(req.slug or req.title)
    existing = await db.skills.find_one({"slug": slug}, {"_id": 0})
    if existing:
        raise HTTPException(
            409, f"A skill with slug '{slug}' already exists — PATCH it instead "
                 f"so its history is preserved."
        )
    skill = Skill(
        slug=slug, title=req.title, body=req.body, tags=req.tags,
        description=(req.description or "").strip() or summarise(req.title, req.body),
        source_agent=req.source_agent, provenance=req.provenance,
        checksum=checksum(req.body, req.title),
    )
    await _save_skill(skill)
    await _snapshot(skill)
    return skill


@api.patch("/skills/{ref}", response_model=Skill)
async def update_skill(ref: str, req: SkillUpdate):
    current = await _find_skill(ref)
    if not current:
        raise HTTPException(404, "Skill not found")
    # Snapshot the state we are leaving, then advance.
    await _snapshot(current)
    updated = current.with_content(
        title=req.title, body=req.body, description=req.description,
        tags=req.tags, status=req.status,
        source_agent=req.source_agent, provenance=req.provenance,
    )
    await _save_skill(updated)
    return updated


@api.delete("/skills/{ref}")
async def delete_skill(ref: str, hard: bool = False):
    current = await _find_skill(ref)
    if not current:
        raise HTTPException(404, "Skill not found")
    if hard:
        await db.skills.delete_one({"id": current.id})
        return {"ok": True, "deleted": current.id, "mode": "hard"}
    # Archiving is the default: memory that turned out to be wrong is still
    # part of how the assistant's understanding evolved.
    await _snapshot(current)
    archived = current.with_content(status="archived")
    await _save_skill(archived)
    return {"ok": True, "archived": current.id, "mode": "archive"}


@api.post("/skills/{ref}/used", response_model=Skill)
async def mark_skill_used(ref: str):
    """Record that this skill informed a plan that succeeded.

    Deliberately not a content edit: it must not bump the revision or touch
    the checksum, or every use would look like an edit to the sync engine and
    two devices reading the same memory would fight over it.
    """
    current = await _find_skill(ref)
    if not current:
        raise HTTPException(404, "Skill not found")
    current.used_count += 1
    current.last_used_at = _now()
    await _save_skill(current)
    return current


@api.get("/skills/{ref}/revisions", response_model=List[SkillRevision])
async def list_skill_revisions(ref: str):
    skill = await _find_skill(ref)
    if not skill:
        raise HTTPException(404, "Skill not found")
    docs = await db.skill_revisions.find({"skill_id": skill.id}, {"_id": 0}) \
        .sort("revision", -1).to_list(200)
    return [SkillRevision(**d) for d in docs]


# --- memory sync ---

class SyncRequest(BaseModel):
    # An explicit folder for this run; empty uses PF1_MEMORY_LOCAL_DIR.
    directory: str = ""
    conflict_policy: Literal["manual", "prefer_local", "prefer_remote"] = "manual"
    dry_run: bool = False


@api.get("/memory/status")
async def memory_status():
    memory_dir = memory_sync.resolve_memory_dir()
    skills = await _load_skills(include_archived=True)
    files = sorted(p.name for p in memory_dir.glob("*.md")) if memory_dir.is_dir() else []
    return {
        "skills_total": len(skills),
        "skills_active": len([s for s in skills if s.status == "active"]),
        "revisions": await db.skill_revisions.count_documents({}),
        "memory_dir": str(memory_dir),
        "memory_dir_exists": memory_dir.is_dir(),
        "files": len(files),
        # Left behind by the replicator when two devices edited the same
        # skill; they need a human, so they are surfaced rather than parsed.
        "conflict_files": [f for f in files if memory_sync.is_conflict_copy(f)],
        # Advisory only — nothing is auto-selected.
        "detected_sync_roots": memory_sync.detect_sync_roots(),
        "configured": bool(os.environ.get("PF1_MEMORY_LOCAL_DIR", "").strip()),
        "at": _now(),
    }


@api.post("/memory/sync")
async def sync_memory(req: SyncRequest):
    remote = memory_sync.build_remote(req.directory)
    local = await _load_skills(include_archived=True)
    report, to_persist = await memory_sync.sync_skills(
        remote, local,
        conflict_policy=req.conflict_policy,
        dry_run=req.dry_run,
    )

    if not req.dry_run:
        for skill in to_persist:
            await _save_skill(skill)
            await _snapshot(skill)

    unresolved = report.conflicts or report.conflict_files
    await db.audit.insert_one(AuditRecord(
        kind="system",
        verdict="success" if not unresolved and not report.errors
                else "partial" if not report.errors else "failed",
        summary=f"Memory sync against {report.remote}: {report.summary()}"
                + (f" · {len(report.conflicts)} conflict(s)" if report.conflicts else "")
                + (f" · {len(report.conflict_files)} replicator conflict file(s)"
                   if report.conflict_files else ""),
        args=report.to_dict(),
        tags=["memory", "sync"],
        completed_at=_now(),
    ).model_dump())

    return report.to_dict()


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

from fastapi import Request, Response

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
    storage_backend: str
    storage_reachable: bool
    # Retained so older clients keep parsing this payload; it now means
    # "the configured store answered a ping", whatever that store is.
    mongo_reachable: bool
    capabilities: int
    rules: int
    personas: int
    open_approvals: int
    audit_records: int
    at: str

@api.get("/status/control-plane", response_model=ControlPlaneStatus)
async def control_plane_status():
    storage_ok = True
    try:
        await db.command("ping")
    except Exception:
        storage_ok = False
    return ControlPlaneStatus(
        ok=storage_ok,
        storage_backend=db.backend,
        storage_reachable=storage_ok,
        mongo_reachable=storage_ok,
        capabilities=await db.capabilities.count_documents({}),
        rules=await db.policy_rules.count_documents({}),
        personas=await db.personas.count_documents({}),
        open_approvals=await db.approvals.count_documents({"resolution": None}),
        audit_records=await db.audit.count_documents({}),
        at=_now(),
    )

# ---------------------------------------------------------------------------
# Owner authentication
# ---------------------------------------------------------------------------
# CORS keeps hostile *web pages* out, but it is not a boundary against
# anything else on the device: another app, or any process in Termux, can
# reach 127.0.0.1:8001 directly and resolve a held approval or read the whole
# audit trail. The approval gate only means something if releasing a step
# requires proof you are the owner.
#
# The token is generated on first boot and persisted, so the owner pastes it
# once. `PF1_CONTROL_TOKEN` overrides for a managed deployment.

import hmac
import hashlib
import secrets

# Open endpoints, deliberately minimal:
#   /api/health          — liveness, must answer before anything is configured
#   /api/status/...      — lets the app show "control plane up" during setup,
#                          before the owner has pasted the token
PUBLIC_PATHS = {"/api/health", "/api/status/control-plane"}

# The proxies carry the *gateway's* bearer token in the Authorization header
# and forward it verbatim; demanding the control token in that same header
# would break the contract. Exempting them costs nothing: the gateway enforces
# its own token, so relaying through here needs a credential an attacker could
# equally have used against the gateway directly.
PUBLIC_PREFIXES = ("/api/gateway/", "/api/llama/")


def _load_control_token() -> str:
    configured = os.environ.get("PF1_CONTROL_TOKEN", "").strip()
    if configured:
        return configured
    token_file = ROOT_DIR / "data" / "control.token"
    if token_file.is_file():
        stored = token_file.read_text().strip()
        if stored:
            return stored
    token = secrets.token_hex(16)
    token_file.parent.mkdir(parents=True, exist_ok=True)
    token_file.write_text(token)
    try:
        token_file.chmod(0o600)
    except OSError:
        pass  # best effort; some Android filesystems ignore chmod
    return token


CONTROL_TOKEN = _load_control_token()
_CONTROL_TOKEN_DIGEST = hashlib.sha256(CONTROL_TOKEN.encode()).digest()
# Off only for a deployment that has its own auth in front. Never a default.
AUTH_DISABLED = os.environ.get("PF1_DISABLE_AUTH", "").strip().lower() in ("1", "true", "yes")


def _token_ok(presented: str) -> bool:
    digest = hashlib.sha256(presented.encode()).digest()
    # Constant-time: a timing oracle on the owner token would undermine the
    # whole approval gate.
    return hmac.compare_digest(digest, _CONTROL_TOKEN_DIGEST)


@app.middleware("http")
async def require_owner_token(request: Request, call_next):
    path = request.url.path
    if (AUTH_DISABLED
            or not path.startswith("/api")
            or path in PUBLIC_PATHS
            or path.startswith(PUBLIC_PREFIXES)
            or request.method == "OPTIONS"):   # CORS preflight carries no auth
        return await call_next(request)

    header = request.headers.get("authorization", "")
    presented = header[7:] if header.lower().startswith("bearer ") else ""
    if not presented or not _token_ok(presented):
        return Response(
            content='{"detail":"control-plane auth required — set the owner token in Settings"}',
            status_code=401, media_type="application/json",
        )
    return await call_next(request)


# ---------------------------------------------------------------------------
# App wiring
# ---------------------------------------------------------------------------

app.include_router(api)

# The control plane binds loopback, but "loopback" is not a security boundary
# in a browser: any page the owner visits can issue cross-origin requests to
# 127.0.0.1. With `allow_origins=["*"]` that meant any website could read the
# entire audit trail and — worse — POST to /approvals/{id} to release a step
# the owner had deliberately left held. The approval gate is the core safety
# mechanism; it cannot be reachable from arbitrary web content.
#
# Default to the local dev origins only. Override for a hosted deployment.
DEFAULT_ORIGINS = [
    "http://localhost:8081", "http://127.0.0.1:8081",   # expo dev server
    "http://localhost:8082", "http://127.0.0.1:8082",
    "http://localhost:19006", "http://127.0.0.1:19006",  # expo web legacy
]
_configured_origins = os.environ.get("PF1_ALLOWED_ORIGINS", "").strip()
ALLOWED_ORIGINS = ([o.strip() for o in _configured_origins.split(",") if o.strip()]
                   if _configured_origins else DEFAULT_ORIGINS)

if "*" in ALLOWED_ORIGINS:
    log.warning("PF1_ALLOWED_ORIGINS is '*' — any website the owner visits can "
                "read the audit trail and resolve approvals. Do not ship this.")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.on_event("startup")
async def _startup():
    await seed()
    if AUTH_DISABLED:
        log.warning("PF1_DISABLE_AUTH is set — the control plane is unauthenticated. "
                    "Anything that can reach this port can resolve approvals.")
    else:
        log.info("control-plane owner token: %s (paste into Settings → Control plane)",
                 CONTROL_TOKEN)

@app.on_event("shutdown")
async def _shutdown():
    await db.close()
