"""Provider failure taxonomy.

Each maps to exactly one terminal execution state. Keeping them distinct is
what lets the audit say *why* a run failed instead of collapsing everything
into "provider error".
"""

from __future__ import annotations

from typing import Optional


class ProviderError(RuntimeError):
    """Base for every provider-originated failure."""


class ProviderRejected(ProviderError):
    """The provider refused: auth, malformed request, content policy, 4xx."""

    def __init__(self, message: str, status: Optional[int] = None,
                 retry_after_seconds: Optional[float] = None) -> None:
        super().__init__(message)
        self.status = status
        self.retry_after_seconds = retry_after_seconds


class ProviderTimeout(ProviderError):
    """No progress within the streaming idle timeout."""


class TransportError(ProviderError):
    """Connection failed or dropped mid-stream."""


class ProtocolError(ProviderError):
    """Bytes arrived but did not parse as the provider's own protocol.

    Distinct from TransportError on purpose: a malformed stream means the
    provider (or something between) is broken in a way a retry rarely fixes,
    and it must never be reported as a partial success.
    """


__all__ = [
    "ProtocolError",
    "ProviderError",
    "ProviderRejected",
    "ProviderTimeout",
    "TransportError",
]
