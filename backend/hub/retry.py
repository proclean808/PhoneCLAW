"""Retry classification (Phase 1B item 5).

Classification answers one question: *may this be retried against the same
provider?* It never answers "which other provider should we try" — there is no
such function in this module, by design. Cross-provider fallback requires a new
routing decision and a new approval, which happens above this layer.

Retries are same-provider, same-request, bounded, and only for classes where a
retry could plausibly succeed. An auth failure or a malformed request is fatal:
retrying it just burns the operator's rate limit.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

from . import execution

RetryClass = Literal[
    "RETRYABLE_TRANSPORT",   # connection reset, DNS blip, dropped stream
    "RETRYABLE_RATE_LIMIT",  # 429 / provider overloaded
    "RETRYABLE_SERVER",      # 5xx
    "FATAL_AUTH",            # 401 / 403 — a retry cannot fix credentials
    "FATAL_REQUEST",         # 400 / 422 — the request itself is wrong
    "FATAL_PROTOCOL",        # provider bytes did not parse
    "FATAL_TIMEOUT",         # idle timeout; the operator's deadline is spent
    "FATAL_CANCELLED",       # operator cancelled
]

RETRYABLE = frozenset({"RETRYABLE_TRANSPORT", "RETRYABLE_RATE_LIMIT", "RETRYABLE_SERVER"})

#: Terminal execution state each class resolves to when retries are exhausted.
TERMINAL_STATE_FOR = {
    "RETRYABLE_TRANSPORT": execution.TRANSPORT_FAILURE,
    "RETRYABLE_RATE_LIMIT": execution.PROVIDER_REJECTED,
    "RETRYABLE_SERVER": execution.PROVIDER_REJECTED,
    "FATAL_AUTH": execution.PROVIDER_REJECTED,
    "FATAL_REQUEST": execution.PROVIDER_REJECTED,
    "FATAL_PROTOCOL": execution.PROTOCOL_FAILURE,
    "FATAL_TIMEOUT": execution.PROVIDER_TIMEOUT,
    "FATAL_CANCELLED": execution.CANCELLED,
}


@dataclass(frozen=True)
class RetryDecision:
    retry_class: RetryClass
    retryable: bool
    terminal_state: str
    detail: str = ""
    retry_after_seconds: Optional[float] = None

    @property
    def substitutes_provider(self) -> bool:
        """Always False. Present so the invariant is assertable in tests."""
        return False


def classify_status(status: int, detail: str = "",
                    retry_after_seconds: Optional[float] = None) -> RetryDecision:
    """Classify an HTTP status from a provider."""
    if status == 429:
        cls: RetryClass = "RETRYABLE_RATE_LIMIT"
    elif status in (401, 403):
        cls = "FATAL_AUTH"
    elif status in (408, 504):
        cls = "FATAL_TIMEOUT"
    elif 500 <= status < 600:
        cls = "RETRYABLE_SERVER"
    elif 400 <= status < 500:
        cls = "FATAL_REQUEST"
    else:
        cls = "FATAL_REQUEST"
    return RetryDecision(
        retry_class=cls,
        retryable=cls in RETRYABLE,
        terminal_state=TERMINAL_STATE_FOR[cls],
        detail=detail or f"HTTP {status}",
        retry_after_seconds=retry_after_seconds,
    )


def classify_exception(exc: BaseException) -> RetryDecision:
    """Classify a transport- or parse-level exception."""
    from .providers.errors import ProtocolError, ProviderTimeout, TransportError

    if isinstance(exc, ProtocolError):
        cls: RetryClass = "FATAL_PROTOCOL"
    elif isinstance(exc, ProviderTimeout):
        cls = "FATAL_TIMEOUT"
    elif isinstance(exc, TransportError):
        cls = "RETRYABLE_TRANSPORT"
    else:
        name = type(exc).__name__.lower()
        if "timeout" in name:
            cls = "FATAL_TIMEOUT"
        elif "connect" in name or "network" in name or "transport" in name:
            cls = "RETRYABLE_TRANSPORT"
        else:
            cls = "FATAL_REQUEST"
    return RetryDecision(
        retry_class=cls,
        retryable=cls in RETRYABLE,
        terminal_state=TERMINAL_STATE_FOR[cls],
        detail=f"{type(exc).__name__}: {exc}",
    )


def backoff_seconds(attempt: int, base: float = 0.5, cap: float = 8.0) -> float:
    """Deterministic exponential backoff. No jitter — keeps tests reproducible.

    Callers that need jitter add it themselves; a spend-controlled path should
    not have a nondeterministic retry schedule baked in at this level.
    """
    return min(cap, base * (2 ** max(0, attempt - 1)))


__all__ = [
    "RETRYABLE",
    "RetryClass",
    "RetryDecision",
    "backoff_seconds",
    "classify_exception",
    "classify_status",
]
