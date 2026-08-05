"""Approval binding and expiry enforcement (Phase 1B item 8).

An approval is not "the operator said yes to this provider". It is a signed-off
envelope bound to five things:

    provider_id · model_id · request_hash · disclosure_hash · cost ceiling

Change any of them and the approval no longer applies. That is what makes
"a changed request invalidates its approval" enforceable rather than aspirational:
the request hash is recomputed at dispatch and compared, so a mutated prompt
cannot ride on an approval the operator granted for different text.

There is deliberately no way to construct an envelope with an unbounded ceiling —
`maximum_cost_usd_micros` is required and must be positive.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator

from .hashing import sha256_of
from .versioning import (
    SchemaFingerprintMismatch,
    SchemaVersion,
    current_version,
    schema_fingerprint,
)

DEFAULT_TTL_SECONDS = 900  # 15 minutes


class ApprovalInvalid(RuntimeError):
    """The approval does not authorize this dispatch."""


class ApprovalExpired(ApprovalInvalid):
    """The approval aged out before dispatch."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse(ts: str) -> datetime:
    parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


class CostAuthorization(BaseModel):
    """The precise envelope an operator authorizes."""

    approval_type: Literal["CostAuthorization"] = "CostAuthorization"
    schema_version: SchemaVersion = Field(default_factory=current_version)
    #: Fingerprint of the contract this approval was minted under. A contract
    #: change between approval and dispatch invalidates it.
    schema_fingerprint: str = Field(default_factory=schema_fingerprint)
    provider_id: str
    model_id: str
    request_hash: str
    disclosure_hash: str
    maximum_input_tokens: int
    maximum_output_tokens: int
    maximum_cost_usd_micros: int
    expires_at: str

    @field_validator("maximum_cost_usd_micros")
    @classmethod
    def _bounded_spend(cls, v: int) -> int:
        if v <= 0:
            raise ValueError(
                "maximum_cost_usd_micros must be positive — an unbounded spend "
                "ceiling is never authorized"
            )
        return v

    @field_validator("maximum_input_tokens", "maximum_output_tokens")
    @classmethod
    def _bounded_tokens(cls, v: int) -> int:
        if v <= 0:
            raise ValueError("token ceilings must be positive")
        return v

    # -- lifecycle ---------------------------------------------------------

    def is_expired(self, now: Optional[datetime] = None) -> bool:
        return (now or _now()) >= _parse(self.expires_at)

    def verify(self, request: Any, disclosure_hash: str,
               now: Optional[datetime] = None) -> None:
        """Raise unless this envelope authorizes exactly `request`.

        Order matters: expiry is checked first so an operator debugging a stale
        approval sees "expired" rather than a confusing hash mismatch.
        """
        if self.is_expired(now):
            raise ApprovalExpired(
                f"approval expired at {self.expires_at}; request a new authorization"
            )
        current = schema_fingerprint()
        if self.schema_fingerprint != current:
            raise SchemaFingerprintMismatch(
                "the wire contract changed after this approval was granted "
                f"(approved under {self.schema_fingerprint}, dispatching under "
                f"{current}) — the operator authorized a different contract"
            )
        if request.provider_id != self.provider_id:
            raise ApprovalInvalid(
                f"approval authorizes provider {self.provider_id!r}, "
                f"dispatch targets {request.provider_id!r}"
            )
        if request.model_id != self.model_id:
            raise ApprovalInvalid(
                f"approval authorizes model {self.model_id!r}, "
                f"dispatch targets {request.model_id!r}"
            )
        actual = request.request_hash()
        if actual != self.request_hash:
            raise ApprovalInvalid(
                "request changed after approval — approved "
                f"{self.request_hash}, dispatching {actual}"
            )
        if disclosure_hash != self.disclosure_hash:
            raise ApprovalInvalid(
                "disclosure changed after approval — approved "
                f"{self.disclosure_hash}, dispatching {disclosure_hash}"
            )


def disclosure_hash_for(disclosure: dict) -> str:
    return sha256_of(disclosure)


def build_authorization(
    request: Any,
    disclosure: dict,
    maximum_input_tokens: int,
    maximum_output_tokens: int,
    maximum_cost_usd_micros: int,
    ttl_seconds: int = DEFAULT_TTL_SECONDS,
    now: Optional[datetime] = None,
) -> CostAuthorization:
    """Mint an envelope bound to this exact request and disclosure."""
    issued = now or _now()
    return CostAuthorization(
        provider_id=request.provider_id,
        model_id=request.model_id,
        request_hash=request.request_hash(),
        disclosure_hash=disclosure_hash_for(disclosure),
        maximum_input_tokens=maximum_input_tokens,
        maximum_output_tokens=maximum_output_tokens,
        maximum_cost_usd_micros=maximum_cost_usd_micros,
        expires_at=(issued + timedelta(seconds=ttl_seconds)).isoformat(),
    )


__all__ = [
    "ApprovalExpired",
    "ApprovalInvalid",
    "CostAuthorization",
    "DEFAULT_TTL_SECONDS",
    "build_authorization",
    "disclosure_hash_for",
]
