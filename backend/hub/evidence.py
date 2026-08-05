"""Immutable provider-response evidence (Phase 1B item 7).

Mirrors the V1 `ExecutionEvidence` precedent: enough to reconstruct what
crossed the wire, with credentials redacted. The V1 rule was
`auth_token: "redacted:sha256:<prefix>"` — proving a real token was present
without storing it — and the same trick is used here.

Evidence is sealed with a content hash and never mutated afterwards. A run that
failed carries evidence too; that is precisely when it matters.
"""

from __future__ import annotations

import hashlib
from typing import Any, Dict, Optional

from pydantic import BaseModel, Field

from .hashing import sha256_of
from .versioning import SchemaVersion, current_version, schema_fingerprint

_REDACT_KEYS = {
    "x-api-key", "authorization", "api_key", "apikey", "auth_token",
    "anthropic-api-key", "openai-api-key", "cookie", "set-cookie",
    "proxy-authorization", "bearer",
}


def redact_secret(value: str) -> str:
    """Prove a credential was present without retaining it."""
    if not value:
        return "absent"
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()[:8]
    return f"redacted:sha256:{digest}"


def redact_mapping(mapping: Dict[str, Any]) -> Dict[str, Any]:
    """Redact known credential keys, case-insensitively, at any depth."""
    out: Dict[str, Any] = {}
    for k, v in mapping.items():
        if k.lower() in _REDACT_KEYS:
            out[k] = redact_secret(str(v))
        elif isinstance(v, dict):
            out[k] = redact_mapping(v)
        else:
            out[k] = v
    return out


class ProviderEvidence(BaseModel):
    """What the provider was asked and what it actually returned."""

    schema_version: SchemaVersion = Field(default_factory=current_version)
    schema_fingerprint: str = Field(default_factory=schema_fingerprint)
    provider_id: str
    model_id: str
    endpoint: str
    request_hash: str
    # Full outbound body, credentials redacted. Headers are stored separately
    # because that is where credentials live.
    request_body: Dict[str, Any] = Field(default_factory=dict)
    request_headers: Dict[str, Any] = Field(default_factory=dict)
    http_status: Optional[int] = None
    response_headers: Dict[str, Any] = Field(default_factory=dict)
    # Raw decoded text, plus the semantic outcome. `complete` is the provider's
    # own end-of-message signal, NOT an HTTP 200.
    output_text: str = ""
    complete: bool = False
    incomplete_reason: Optional[str] = None
    stop_reason: Optional[str] = None
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd_micros: Optional[int] = None
    duration_ms: int = 0
    attempts: int = 1
    terminal_state: str = ""
    hash: str = ""

    def sealed(self) -> "ProviderEvidence":
        payload = self.model_dump(exclude={"hash"})
        return self.model_copy(update={"hash": sha256_of(payload)})

    def verify_hash(self) -> bool:
        return bool(self.hash) and self.hash == sha256_of(self.model_dump(exclude={"hash"}))


def build_evidence(
    provider_id: str,
    model_id: str,
    endpoint: str,
    request_hash: str,
    request_body: Dict[str, Any],
    request_headers: Dict[str, Any],
    output_text: str,
    complete: bool,
    terminal_state: str,
    http_status: Optional[int] = None,
    incomplete_reason: Optional[str] = None,
    stop_reason: Optional[str] = None,
    input_tokens: int = 0,
    output_tokens: int = 0,
    cost_usd_micros: Optional[int] = None,
    duration_ms: int = 0,
    attempts: int = 1,
) -> ProviderEvidence:
    return ProviderEvidence(
        provider_id=provider_id,
        model_id=model_id,
        endpoint=endpoint,
        request_hash=request_hash,
        request_body=redact_mapping(request_body),
        request_headers=redact_mapping(request_headers),
        http_status=http_status,
        output_text=output_text,
        complete=complete,
        incomplete_reason=incomplete_reason,
        stop_reason=stop_reason,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cost_usd_micros=cost_usd_micros,
        duration_ms=duration_ms,
        attempts=attempts,
        terminal_state=terminal_state,
    ).sealed()


__all__ = ["ProviderEvidence", "build_evidence", "redact_mapping", "redact_secret"]
