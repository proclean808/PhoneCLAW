"""Adapter interfaces and registry (Phase 1A items 4 and 8).

Two rules govern this module, both from adrs/0001:

1. **Adding an adapter does not change the default reasoning path.** The local
   planner stays the default; nothing here is consulted unless a HubCommand
   names a model explicitly.
2. **Cloud adapters are disabled until individually configured.** Registration
   is not enablement. An adapter becomes enabled only when its own credential
   env var is present, and `LocalPlannerAdapter` is the only adapter enabled by
   default. There is deliberately no "enable all" switch.

No adapter performs a network call in Phase 1A. `stream()` on the remote
adapters raises `AdapterDisabled` until Phase 1B wires real provider SDKs; the
registry and gating are what Phase 1A delivers.
"""

from __future__ import annotations

import abc
import os
from typing import AsyncIterator, Dict, List, Optional

from pydantic import BaseModel, Field

from .contracts import HubCommand, HubEvent, ModelRef, Provenance


class AdapterDisabled(RuntimeError):
    """Raised when a command names an adapter that is not configured.

    This is never recovered from by substituting another provider — it
    surfaces as BLOCKED_ADAPTER_DISABLED.
    """


class AdapterFailure(RuntimeError):
    """A configured adapter failed. Surfaces as BLOCKED_PROVIDER_FAILURE."""


class CapabilityManifest(BaseModel):
    adapter_id: str
    models: List[str] = Field(default_factory=list)
    streaming: bool = True
    tools: bool = False
    vision: bool = False
    max_context_tokens: Optional[int] = None
    remote: bool = True


class HealthStatus(BaseModel):
    adapter_id: str
    enabled: bool
    reachable: Optional[bool] = None      # None = not probed (Phase 1A)
    detail: str = ""


class ModelAdapter(abc.ABC):
    """The internal contract every model integration implements."""

    id: str
    remote: bool = True
    #: Env var whose presence individually configures this adapter.
    credential_env: Optional[str] = None

    @abc.abstractmethod
    def capabilities(self) -> CapabilityManifest: ...

    def enabled(self) -> bool:
        """Configured-and-permitted check. Absent credential = disabled."""
        if not self.remote:
            return True
        if not self.credential_env:
            return False
        return bool(os.environ.get(self.credential_env, "").strip())

    def health(self) -> HealthStatus:
        on = self.enabled()
        return HealthStatus(
            adapter_id=self.id,
            enabled=on,
            detail="configured" if on else f"disabled — {self.credential_env} not set",
        )

    @abc.abstractmethod
    def stream(self, command: HubCommand, model: ModelRef) -> AsyncIterator[HubEvent]:
        """Yield HubEvents for one branch. Must raise AdapterDisabled if off."""
        ...

    def _guard(self) -> None:
        if not self.enabled():
            raise AdapterDisabled(
                f"adapter {self.id} is not configured"
                + (f" — set {self.credential_env}" if self.credential_env else "")
            )


class LocalPlannerAdapter(ModelAdapter):
    """The on-device llama.cpp planner — the V1 default reasoning path.

    Always enabled: it is local, so there is no credential to configure and no
    disclosure to make. It stays the default precisely because it is the only
    adapter that sends nothing off device.
    """

    id = "local.llama"
    remote = False
    credential_env = None

    def capabilities(self) -> CapabilityManifest:
        return CapabilityManifest(
            adapter_id=self.id,
            models=["llama-local"],
            streaming=True,
            remote=False,
        )

    async def stream(self, command: HubCommand, model: ModelRef) -> AsyncIterator[HubEvent]:
        # Phase 1A does not re-implement the planner. The existing V1 llama
        # path in the client remains authoritative; this adapter exists so the
        # local model is addressable by the same contract as remote ones.
        raise AdapterDisabled(
            "local.llama is addressed through the existing V1 planner path, "
            "not through hub streaming, in Phase 1A"
        )
        yield  # pragma: no cover  (makes this an async generator)


class _RemoteAdapter(ModelAdapter):
    """Shared base for Phase 1B provider integrations."""

    _models: List[str] = []

    def capabilities(self) -> CapabilityManifest:
        return CapabilityManifest(adapter_id=self.id, models=list(self._models), remote=True)

    async def stream(self, command: HubCommand, model: ModelRef) -> AsyncIterator[HubEvent]:
        self._guard()
        raise AdapterFailure(
            f"adapter {self.id} is configured but its provider client is not wired yet "
            "(Phase 1B). No substitution is performed."
        )
        yield  # pragma: no cover


class AnthropicAdapter(_RemoteAdapter):
    id = "anthropic"
    credential_env = "ANTHROPIC_API_KEY"
    _models = ["claude-opus-5", "claude-sonnet-5"]


class OpenAIAdapter(_RemoteAdapter):
    id = "openai"
    credential_env = "OPENAI_API_KEY"
    _models = ["gpt-5"]


class GeminiAdapter(_RemoteAdapter):
    id = "gemini"
    credential_env = "GEMINI_API_KEY"
    _models = ["gemini-2.5-pro"]


class OpenRouterAdapter(_RemoteAdapter):
    id = "openrouter"
    credential_env = "OPENROUTER_API_KEY"
    _models = []


class AdapterRegistry:
    """Holds every known adapter. Registration is not enablement."""

    def __init__(self, adapters: Optional[List[ModelAdapter]] = None) -> None:
        self._adapters: Dict[str, ModelAdapter] = {}
        for a in adapters if adapters is not None else _default_adapters():
            self.register(a)

    def register(self, adapter: ModelAdapter) -> None:
        self._adapters[adapter.id] = adapter

    def get(self, adapter_id: str) -> ModelAdapter:
        if adapter_id not in self._adapters:
            raise AdapterDisabled(f"unknown adapter {adapter_id}")
        return self._adapters[adapter_id]

    def all(self) -> List[ModelAdapter]:
        return list(self._adapters.values())

    def enabled_ids(self) -> List[str]:
        return sorted(a.id for a in self._adapters.values() if a.enabled())

    def health(self) -> List[HealthStatus]:
        return [a.health() for a in self._adapters.values()]

    def resolve(self, refs: List[ModelRef]) -> List[ModelRef]:
        """Validate that every named adapter exists. Does not check enablement.

        Enablement is checked at dispatch so the caller can emit a precise
        BLOCKED_ADAPTER_DISABLED per branch rather than failing the whole run.
        """
        for r in refs:
            self.get(r.adapter_id)
        return refs


def _default_adapters() -> List[ModelAdapter]:
    return [
        LocalPlannerAdapter(),
        AnthropicAdapter(),
        OpenAIAdapter(),
        GeminiAdapter(),
        OpenRouterAdapter(),
    ]


def provenance_for(adapter: ModelAdapter, model: ModelRef, latency_ms: int = 0) -> Provenance:
    return Provenance(
        provider=adapter.id,
        model=model.model,
        latency_ms=latency_ms,
        remote=adapter.remote,
    )


__all__ = [
    "AdapterDisabled",
    "AdapterFailure",
    "AdapterRegistry",
    "AnthropicAdapter",
    "CapabilityManifest",
    "GeminiAdapter",
    "HealthStatus",
    "LocalPlannerAdapter",
    "ModelAdapter",
    "OpenAIAdapter",
    "OpenRouterAdapter",
    "provenance_for",
]
