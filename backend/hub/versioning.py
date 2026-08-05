"""Wire-contract versioning and compatibility gating (Phase 1C-0).

Three jobs, in the order they run:

1. **Version negotiation.** Every root object carries `schema_version`. An
   incompatible major is rejected *before* the payload is deserialized into an
   execution object, so nothing malformed ever reaches the state machine.
2. **Unknown-enum policy.** Enums are split into two registries. A security or
   control-plane enum with an unrecognized member fails closed — an unknown
   `blocked_reason` or `approval_class` could otherwise be silently treated as
   benign. An informational enum preserves the unknown value without granting
   it behaviour.
3. **Schema fingerprinting.** Approvals and run evidence carry a fingerprint of
   the contract they were minted under, so a contract change between approval
   and dispatch invalidates the approval instead of riding on it.

Migrations are *declarable but never automatic*. `gate()` does not migrate; an
incompatible payload is rejected even when a migration covering it is
registered. Migrating during live execution would mean executing something the
operator did not approve.
"""

from __future__ import annotations

import abc
from typing import Any, Dict, FrozenSet, List, Optional, Set, Tuple, get_args

from pydantic import BaseModel, Field

from .hashing import sha256_of

SCHEMA_MAJOR = 1
SCHEMA_MINOR = 0

#: Majors this build can execute. A payload outside this set is rejected.
SUPPORTED_MAJOR = 1
#: Highest minor this build fully understands. Newer minors are accepted only
#: under the non-authoritative rule documented in `negotiate()`.
SUPPORTED_MINOR = 0


class SchemaVersion(BaseModel):
    major: int = SCHEMA_MAJOR
    minor: int = SCHEMA_MINOR

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.major}.{self.minor}"


def current_version() -> SchemaVersion:
    return SchemaVersion(major=SCHEMA_MAJOR, minor=SCHEMA_MINOR)


# ---------------------------------------------------------------------------
# Rejections
# ---------------------------------------------------------------------------

class SchemaRejected(RuntimeError):
    """Base: the payload may not be deserialized into an execution object."""


class MissingSchemaVersion(SchemaRejected):
    """No `schema_version` present. Unversioned payloads are never executed."""


class UnsupportedMajorVersion(SchemaRejected):
    """Major mismatch. Never auto-migrated."""


class UnsupportedMinorVersion(SchemaRejected):
    """Newer minor carrying something authoritative this build cannot honour."""


class UnknownSecurityEnum(SchemaRejected):
    """A security/control-plane enum carried an unrecognized member."""


class SchemaFingerprintMismatch(SchemaRejected):
    """The contract changed between approval and dispatch."""


# ---------------------------------------------------------------------------
# Enum registries
# ---------------------------------------------------------------------------

def _members(literal_alias) -> FrozenSet[str]:
    return frozenset(str(v) for v in get_args(literal_alias))


def _security_enums() -> Dict[str, FrozenSet[str]]:
    """Enums that can alter permissions, routing, cost, approval, identity or
    terminal-state semantics. Unknown member => fail closed."""
    from . import execution as ex
    from .contracts import (
        ApprovalClass,
        ArbitrationPolicy,
        BlockedReason,
        ExecutionMode,
        HubEventType,
    )

    return {
        "event_type": _members(HubEventType),
        "blocked_reason": _members(BlockedReason),
        "approval_class": _members(ApprovalClass),
        "mode": _members(ExecutionMode),
        "arbitrate": _members(ArbitrationPolicy),
        "approval_type": frozenset({"CostAuthorization"}),
        "terminal_state": frozenset(ex.TRANSITIONS.keys()),
        "state": frozenset(ex.TRANSITIONS.keys()),
    }


def _informational_enums() -> Dict[str, FrozenSet[str]]:
    """Descriptive only. An unknown member is preserved, never actioned."""
    from .contracts import SourceReference

    kinds = _members(SourceReference.model_fields["kind"].annotation)
    return {
        "kind": kinds,
        # Provider-defined and expected to grow; it never gates anything.
        "stop_reason": frozenset({"end_turn", "max_tokens", "stop_sequence", "tool_use"}),
    }


SECURITY_ENUMS: Dict[str, FrozenSet[str]] = {}
INFORMATIONAL_ENUMS: Dict[str, FrozenSet[str]] = {}


def _ensure_registries() -> None:
    global SECURITY_ENUMS, INFORMATIONAL_ENUMS
    if not SECURITY_ENUMS:
        SECURITY_ENUMS = _security_enums()
    if not INFORMATIONAL_ENUMS:
        INFORMATIONAL_ENUMS = _informational_enums()


class UnknownEnumValue(BaseModel):
    """A preserved informational value that grants no behaviour."""

    field: str
    value: str

    def known(self) -> bool:
        return False


# ---------------------------------------------------------------------------
# Negotiation
# ---------------------------------------------------------------------------

class Negotiation(BaseModel):
    version: SchemaVersion
    accepted: bool
    newer_minor: bool = False
    unknown_fields: List[str] = Field(default_factory=list)
    unknown_informational: List[UnknownEnumValue] = Field(default_factory=list)
    detail: str = ""


def parse_version(payload: Any) -> SchemaVersion:
    if not isinstance(payload, dict):
        raise MissingSchemaVersion("payload is not an object; no schema_version")
    raw = payload.get("schema_version")
    if raw is None:
        raise MissingSchemaVersion(
            "payload carries no schema_version — unversioned payloads are never executed"
        )
    if isinstance(raw, SchemaVersion):
        return raw
    if not isinstance(raw, dict) or "major" not in raw or "minor" not in raw:
        raise MissingSchemaVersion(f"malformed schema_version: {raw!r}")
    try:
        return SchemaVersion(major=int(raw["major"]), minor=int(raw["minor"]))
    except (TypeError, ValueError) as e:
        raise MissingSchemaVersion(f"malformed schema_version: {raw!r}") from e


def negotiate(version: SchemaVersion) -> Negotiation:
    """Decide whether this build may execute a payload of `version`.

    A newer minor is admissible only under the rule that everything it adds is
    non-authoritative. This build cannot inspect the semantics of a field it has
    never seen, so it enforces the rule the only way it can: unknown fields are
    ignored (never read, so never authoritative), and any unknown member of a
    security enum fails closed. `gate()` performs that second check.
    """
    if version.major != SUPPORTED_MAJOR:
        raise UnsupportedMajorVersion(
            f"schema major {version.major} is not supported (this build speaks "
            f"major {SUPPORTED_MAJOR}); no implicit migration is performed"
        )
    newer = version.minor > SUPPORTED_MINOR
    return Negotiation(
        version=version,
        accepted=True,
        newer_minor=newer,
        detail=(
            f"newer minor {version.minor} > {SUPPORTED_MINOR}: unknown fields are "
            "ignored and unknown security enums fail closed"
            if newer else f"exact minor {version.minor}"
        ),
    )


# ---------------------------------------------------------------------------
# The gate
# ---------------------------------------------------------------------------

def _walk(node: Any, path: str, known_fields: Optional[Set[str]],
          unknown_fields: List[str], unknown_info: List[UnknownEnumValue]) -> None:
    _ensure_registries()
    if isinstance(node, dict):
        for key, value in node.items():
            here = f"{path}.{key}" if path else key
            if isinstance(value, str):
                allowed = SECURITY_ENUMS.get(key)
                if allowed is not None and value not in allowed:
                    raise UnknownSecurityEnum(
                        f"unknown value {value!r} for security enum {key!r} at {here} — "
                        "failing closed"
                    )
                info = INFORMATIONAL_ENUMS.get(key)
                if info is not None and value not in info:
                    unknown_info.append(UnknownEnumValue(field=here, value=value))
            if known_fields is not None and not path and key not in known_fields:
                unknown_fields.append(key)
            _walk(value, here, None, unknown_fields, unknown_info)
    elif isinstance(node, list):
        for i, item in enumerate(node):
            _walk(item, f"{path}[{i}]", None, unknown_fields, unknown_info)


def gate(payload: Dict[str, Any], model: Optional[type] = None) -> Negotiation:
    """Validate a raw payload BEFORE it becomes an execution object.

    Raises on: missing version, unsupported major, or an unknown security enum
    anywhere in the tree. Returns a Negotiation recording anything preserved.

    Deliberately does not migrate. An incompatible payload is rejected even when
    a migration covering it is registered — see `MigrationRegistry`.
    """
    version = parse_version(payload)
    result = negotiate(version)
    known: Optional[Set[str]] = set(model.model_fields) if model is not None else None
    unknown_fields: List[str] = []
    unknown_info: List[UnknownEnumValue] = []
    _walk(payload, "", known, unknown_fields, unknown_info)
    result.unknown_fields = unknown_fields
    result.unknown_informational = unknown_info
    if unknown_fields and not result.newer_minor:
        # Same-minor payloads have no licence to carry fields this build does
        # not know; that is a mismatch, not forward compatibility.
        raise UnsupportedMinorVersion(
            f"unknown field(s) {unknown_fields} at schema {version} — "
            "same-minor payloads must not carry unrecognized fields"
        )
    return result


# ---------------------------------------------------------------------------
# Fingerprinting
# ---------------------------------------------------------------------------

def schema_document() -> Dict[str, Any]:
    """The exported contract. Single source for the file and the fingerprint."""
    from .approval import CostAuthorization
    from .contracts import (
        CommandEnvelope,
        HubCommand,
        HubEvent,
        ModelRef,
        Provenance,
        SourceReference,
    )
    from .evidence import ProviderEvidence

    models = {
        "HubCommand": HubCommand,
        "HubEvent": HubEvent,
        "CommandEnvelope": CommandEnvelope,
        "CostAuthorization": CostAuthorization,
        "ProviderEvidence": ProviderEvidence,
        "ModelRef": ModelRef,
        "Provenance": Provenance,
        "SourceReference": SourceReference,
        "SchemaVersion": SchemaVersion,
    }
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "PlatFormula.ONE command hub contracts",
        "description": (
            "Generated from backend/hub/ models — do not edit by hand. "
            "See adrs/0001-multi-chat-command-hub.md."
        ),
        "schema_version": {"major": SCHEMA_MAJOR, "minor": SCHEMA_MINOR},
        "$defs": {name: m.model_json_schema(ref_template="#/$defs/{model}")
                  for name, m in models.items()},
    }


def schema_fingerprint() -> str:
    """Stable hash of the contract. Changes whenever any bound model changes."""
    return sha256_of(schema_document())


# ---------------------------------------------------------------------------
# Migration interfaces (declarable, never automatic)
# ---------------------------------------------------------------------------

class Migration(abc.ABC):
    """An explicit, offline transformation between two schema majors."""

    from_major: int
    to_major: int

    @abc.abstractmethod
    def apply(self, payload: Dict[str, Any]) -> Dict[str, Any]: ...


class MigrationRegistry:
    """Holds migrations. Nothing on the execution path consults this.

    `migrate()` is offline tooling: it must be called deliberately, and it
    refuses to run when the caller marks itself as live execution.
    """

    def __init__(self) -> None:
        self._migrations: Dict[Tuple[int, int], Migration] = {}

    def register(self, migration: Migration) -> None:
        self._migrations[(migration.from_major, migration.to_major)] = migration

    def get(self, from_major: int, to_major: int) -> Optional[Migration]:
        return self._migrations.get((from_major, to_major))

    def migrate(self, payload: Dict[str, Any], to_major: int = SUPPORTED_MAJOR,
                *, during_live_execution: bool = False) -> Dict[str, Any]:
        if during_live_execution:
            raise SchemaRejected(
                "implicit migration during live execution is prohibited — an "
                "operator approved the payload as written, not as migrated"
            )
        version = parse_version(payload)
        migration = self.get(version.major, to_major)
        if migration is None:
            raise UnsupportedMajorVersion(
                f"no registered migration {version.major} -> {to_major}"
            )
        out = migration.apply(dict(payload))
        out["schema_version"] = {"major": to_major, "minor": SUPPORTED_MINOR}
        return out


__all__ = [
    "INFORMATIONAL_ENUMS",
    "Migration",
    "MigrationRegistry",
    "MissingSchemaVersion",
    "Negotiation",
    "SCHEMA_MAJOR",
    "SCHEMA_MINOR",
    "SECURITY_ENUMS",
    "SUPPORTED_MAJOR",
    "SUPPORTED_MINOR",
    "SchemaFingerprintMismatch",
    "SchemaRejected",
    "SchemaVersion",
    "UnknownEnumValue",
    "UnknownSecurityEnum",
    "UnsupportedMajorVersion",
    "UnsupportedMinorVersion",
    "current_version",
    "gate",
    "negotiate",
    "parse_version",
    "schema_document",
    "schema_fingerprint",
]
