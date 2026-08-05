"""Shared HubCommand / HubEvent contracts (Phase 1A item 1).

These are the canonical wire contracts for the command hub. Every client — the
authoritative native Kotlin/Compose control plane, and later the subordinate
desktop and web clients — implements *these* shapes. The Python definitions here
are the source of truth; `scripts/export_hub_schema.py` emits JSON Schema from
them so other languages can generate their own types without hand-copying.

Design constraints carried over from V1 (adrs/0001):
- Every event is content-addressed with `hash` so the ledger stays append-only
  and tamper-evident.
- `parent_event_id` makes the transcript a graph, not a flat list, so each
  model's raw branch survives arbitration instead of being collapsed.
- Provenance (`provider`, `model`, `latency_ms`, `cost_usd`) rides on the event
  itself, matching the V1 audit-evidence precedent.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional
import hashlib
import json
import uuid

from pydantic import BaseModel, Field

from .approval import CostAuthorization
from .versioning import SchemaVersion, current_version


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Enumerations
# ---------------------------------------------------------------------------

ExecutionMode = Literal[
    "single",      # one model, the ordinary path
    "parallel",    # same request dispatched simultaneously
    "specialist",  # subtasks routed by capability
    "debate",      # adapters critique one another
    "pipeline",    # output of one becomes input to the next
    "quorum",      # requires agreement above a threshold
    "judge",       # a designated model selects or synthesizes
    "shadow",      # secondary runs without influencing output
    "fallback",    # only after explicit primary failure
]

ArbitrationPolicy = Literal["none", "quorum", "judge"]

HubEventType = Literal[
    "USER_INPUT",
    "MODEL_DELTA",
    "TOOL_CALL",
    "TOOL_RESULT",
    "APPROVAL_REQUIRED",
    "USAGE",            # token/cost accounting for one branch
    "PROVIDER_EVIDENCE",  # immutable record of what the provider actually returned
    "ERROR",
    "BLOCKED",
    "CANCELLED",
    "FINAL",
]

# Phase 1A item 7, extended in Phase 1B. A blocked run is a first-class terminal
# outcome, never an empty success and never a silent degrade to another provider.
BlockedReason = Literal[
    "BLOCKED_PROVIDER_FAILURE",   # one or more adapters failed; no substitution made
    "BLOCKED_QUORUM_FAILURE",     # agreement threshold not reached
    "BLOCKED_INSUFFICIENT_QUORUM",  # too few adapters answered to even evaluate quorum
    "BLOCKED_ADAPTER_DISABLED",   # adapter not individually configured
    "BLOCKED_POLICY_DENIED",      # policy gate refused the command
    "BLOCKED_APPROVAL_REQUIRED",  # awaiting owner approval
    "BLOCKED_UI_CHANGED",         # browser worker lost page semantics (Phase 2)
    # --- Phase 1B terminal failures ---
    "BLOCKED_APPROVAL_EXPIRED",     # approval aged out before dispatch
    "BLOCKED_APPROVAL_INVALIDATED",  # request/provider/model changed after approval
    "BLOCKED_COST_CEILING",         # authorized spend or token ceiling reached
    "BLOCKED_PROVIDER_REJECTED",    # provider refused (auth, 4xx, content policy)
    "BLOCKED_PROVIDER_TIMEOUT",     # no progress within the streaming idle timeout
    "BLOCKED_TRANSPORT_FAILURE",    # connection failed or dropped
    "BLOCKED_PROTOCOL_FAILURE",     # provider bytes did not parse as its own protocol
]

ApprovalClass = Literal["LOW_RISK", "DISCLOSURE", "COST", "HIGH_RISK"]


# ---------------------------------------------------------------------------
# Supporting shapes
# ---------------------------------------------------------------------------

class ModelRef(BaseModel):
    """A resolved reference to one adapter-backed model."""

    adapter_id: str                     # e.g. "anthropic", "local.llama"
    model: Optional[str] = None         # provider-specific model id
    role: Optional[str] = None          # debate role: "architect", "critic", ...

    def key(self) -> str:
        return f"{self.adapter_id}:{self.model or 'default'}"


class SourceReference(BaseModel):
    """Where a claim came from. Drives citation validation."""

    kind: Literal["url", "file", "tool_result", "prior_event"]
    locator: str
    title: Optional[str] = None
    retrieved_at: Optional[str] = None


class Provenance(BaseModel):
    """Per-branch provenance. Mirrors the V1 audit evidence model."""

    provider: str
    model: Optional[str] = None
    latency_ms: Optional[int] = None
    cost_usd: Optional[float] = None
    tokens_in: Optional[int] = None
    tokens_out: Optional[int] = None
    # True only when the bytes actually crossed a network boundary to a
    # third party. The UI uses this for disclosure; never infer it.
    remote: bool = False


class CommandEnvelope(BaseModel):
    """The signed envelope described in the ADR's security boundaries.

    Phase 1A stores and validates the envelope but does not yet verify
    `signature` against a hardware-backed key — that is V1.1 (StrongBox/Knox).
    The field exists now so the wire format does not change later.
    """

    command_id: str = Field(default_factory=lambda: _uid("cmd"))
    issuer_device: str
    workspace_id: str
    issued_at: str = Field(default_factory=_now)
    expires_at: Optional[str] = None
    nonce: str = Field(default_factory=lambda: uuid.uuid4().hex)
    requested_capabilities: List[str] = Field(default_factory=list)
    approval_class: ApprovalClass = "LOW_RISK"
    signature: Optional[str] = None


# ---------------------------------------------------------------------------
# HubCommand
# ---------------------------------------------------------------------------

class HubCommand(BaseModel):
    """One immutable task envelope (ADR core operating model, step 1)."""

    #: Wire-contract version. Gated before this becomes an execution object.
    schema_version: SchemaVersion = Field(default_factory=current_version)
    command_id: str = Field(default_factory=lambda: _uid("cmd"))
    workspace_id: str = "ws_default"
    thread_id: str = Field(default_factory=lambda: _uid("thr"))
    parent_event_id: Optional[str] = None

    prompt: str
    models: List[ModelRef] = Field(default_factory=list)
    mode: ExecutionMode = "single"
    arbitrate: ArbitrationPolicy = "none"
    quorum_threshold: float = 0.5      # fraction of responding branches that must agree
    judge: Optional[ModelRef] = None
    preserve_individual_responses: bool = True

    attachments: List[SourceReference] = Field(default_factory=list)
    envelope: Optional[CommandEnvelope] = None
    created_at: str = Field(default_factory=_now)

    #: Cost authorizations keyed by ModelRef.key() ("adapter:model"). A remote
    #: branch dispatches only when its key is present here AND the envelope
    #: still verifies against the request about to be sent.
    authorizations: Dict[str, "CostAuthorization"] = Field(default_factory=dict)

    #: Per-command output cap. Bound into the request hash via normalization.
    max_output_tokens: Optional[int] = None

    def requires_remote(self) -> bool:
        """True when any selected model is not the on-device planner.

        Used by the policy gate to decide whether remote-model disclosure and
        cost approval are needed. Local-only commands never trip it.
        """
        return any(not m.adapter_id.startswith("local.") for m in self.models)


# ---------------------------------------------------------------------------
# HubEvent
# ---------------------------------------------------------------------------

def _canonical(payload: Any) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)


class HubEvent(BaseModel):
    """One node in the append-only conversation graph.

    `hash` covers the identifying fields plus the payload, so a rewritten
    payload no longer matches its own hash. `verify_hash()` re-derives it.
    """

    schema_version: SchemaVersion = Field(default_factory=current_version)
    event_id: str = Field(default_factory=lambda: _uid("evt"))
    workspace_id: str
    thread_id: str
    branch_id: str
    run_id: str
    parent_event_id: Optional[str] = None
    actor: str                                  # "user" | adapter_id | "hub"
    event_type: HubEventType
    payload: Any = None
    source_refs: List[SourceReference] = Field(default_factory=list)
    provenance: Optional[Provenance] = None
    blocked_reason: Optional[BlockedReason] = None
    created_at: str = Field(default_factory=_now)
    hash: str = ""

    def compute_hash(self) -> str:
        material = _canonical(
            {
                "schema_version": self.schema_version.model_dump(),
                "event_id": self.event_id,
                "workspace_id": self.workspace_id,
                "thread_id": self.thread_id,
                "branch_id": self.branch_id,
                "run_id": self.run_id,
                "parent_event_id": self.parent_event_id,
                "actor": self.actor,
                "event_type": self.event_type,
                "payload": self.payload,
                "blocked_reason": self.blocked_reason,
                "created_at": self.created_at,
            }
        )
        return hashlib.sha256(material.encode("utf-8")).hexdigest()

    def sealed(self) -> "HubEvent":
        """Return a copy with `hash` populated. Call once, at write time."""
        return self.model_copy(update={"hash": self.compute_hash()})

    def verify_hash(self) -> bool:
        return bool(self.hash) and self.hash == self.compute_hash()


__all__ = [
    "ApprovalClass",
    "ArbitrationPolicy",
    "BlockedReason",
    "CommandEnvelope",
    "ExecutionMode",
    "HubCommand",
    "HubEvent",
    "HubEventType",
    "ModelRef",
    "Provenance",
    "SourceReference",
]
