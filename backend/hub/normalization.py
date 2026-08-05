"""Provider-neutral request normalization (Phase 1B item 2).

One canonical request shape sits between HubCommand and any provider wire
format. It exists for two reasons:

1. Adapters translate from *this*, not from HubCommand, so provider-specific
   quirks stay inside the adapter.
2. It is the thing that gets hashed. `request_hash` binds an approval to the
   exact bytes the operator authorized, so any later mutation — a changed
   prompt, a raised token cap, a swapped system message — invalidates the
   approval instead of silently riding on it.

The hash is computed over a canonical JSON encoding (sorted keys, no
insignificant whitespace) so it is stable across processes and languages.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from .contracts import HubCommand, ModelRef
from .hashing import canonical_json, sha256_of

Role = Literal["user", "assistant"]


class NormalizedMessage(BaseModel):
    role: Role
    content: str


class NormalizedRequest(BaseModel):
    """What every adapter receives. Provider-agnostic by construction."""

    provider_id: str
    model_id: str
    system: Optional[str] = None
    messages: List[NormalizedMessage] = Field(default_factory=list)
    max_output_tokens: int = 1024
    temperature: Optional[float] = None
    stop_sequences: List[str] = Field(default_factory=list)
    # Metadata is deliberately excluded from the hash: it carries routing and
    # display fields that do not change what the provider is asked to do.
    metadata: Dict[str, Any] = Field(default_factory=dict)

    def hashable(self) -> Dict[str, Any]:
        return {
            "provider_id": self.provider_id,
            "model_id": self.model_id,
            "system": self.system,
            "messages": [m.model_dump() for m in self.messages],
            "max_output_tokens": self.max_output_tokens,
            "temperature": self.temperature,
            "stop_sequences": list(self.stop_sequences),
        }

    def request_hash(self) -> str:
        return sha256_of(self.hashable())


def normalize(command: HubCommand, model: ModelRef,
              default_model_id: Optional[str] = None) -> NormalizedRequest:
    """Project a HubCommand onto one model's normalized request.

    `model.model` wins; `default_model_id` is the adapter's configured default.
    A request with no resolvable model id is an error rather than a guess —
    approvals bind to a model id, so an ambiguous one cannot be authorized.
    """
    model_id = model.model or default_model_id
    if not model_id:
        raise ValueError(
            f"no model id for adapter {model.adapter_id}: name one on the "
            "HubCommand or configure an adapter default"
        )
    return NormalizedRequest(
        provider_id=model.adapter_id,
        model_id=model_id,
        system=_system_for(command, model),
        messages=[NormalizedMessage(role="user", content=command.prompt)],
        max_output_tokens=_max_output_tokens(command),
        metadata={"thread_id": command.thread_id, "command_id": command.command_id,
                  "role": model.role},
    )


def _system_for(command: HubCommand, model: ModelRef) -> Optional[str]:
    """Debate roles become a system instruction; everything else stays bare."""
    if model.role:
        return f"You are acting in the role of: {model.role}."
    return None


def _max_output_tokens(command: HubCommand) -> int:
    declared = command.max_output_tokens
    if isinstance(declared, int) and declared > 0:
        return declared
    return 1024


__all__ = [
    "NormalizedMessage",
    "NormalizedRequest",
    "canonical_json",
    "normalize",
    "sha256_of",
]
