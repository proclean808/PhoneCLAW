"""The remote-execution state machine (Phase 1B).

    REQUESTED
       ↓
    POLICY_EVALUATED
       ↓
    APPROVAL_REQUIRED ──→ APPROVAL_EXPIRED
       ↓
    APPROVED
       ↓
    DISPATCHING
       ↓
    STREAMING
       ├──→ COMPLETED
       ├──→ CANCELLED
       ├──→ PROVIDER_REJECTED
       ├──→ PROVIDER_TIMEOUT
       ├──→ TRANSPORT_FAILURE
       └──→ PROTOCOL_FAILURE

Transitions are checked, not merely documented: `ExecutionMachine.to()` raises
on anything the table below does not permit. The property that matters is at
the bottom — **no terminal failure has an outgoing edge**, so there is no path
from a failed provider to a different provider. Re-routing requires a brand new
command, with its own policy evaluation and its own approval.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, FrozenSet, List, Optional

from .contracts import BlockedReason

ExecutionState = str

REQUESTED: ExecutionState = "REQUESTED"
POLICY_EVALUATED: ExecutionState = "POLICY_EVALUATED"
APPROVAL_REQUIRED: ExecutionState = "APPROVAL_REQUIRED"
APPROVAL_EXPIRED: ExecutionState = "APPROVAL_EXPIRED"
APPROVED: ExecutionState = "APPROVED"
DISPATCHING: ExecutionState = "DISPATCHING"
STREAMING: ExecutionState = "STREAMING"
COMPLETED: ExecutionState = "COMPLETED"
CANCELLED: ExecutionState = "CANCELLED"
PROVIDER_REJECTED: ExecutionState = "PROVIDER_REJECTED"
PROVIDER_TIMEOUT: ExecutionState = "PROVIDER_TIMEOUT"
TRANSPORT_FAILURE: ExecutionState = "TRANSPORT_FAILURE"
PROTOCOL_FAILURE: ExecutionState = "PROTOCOL_FAILURE"
# Not in the diagram's happy path, but a real terminal outcome: the authorized
# ceiling was reached mid-stream and generation was stopped.
COST_CEILING_EXCEEDED: ExecutionState = "COST_CEILING_EXCEEDED"
POLICY_DENIED: ExecutionState = "POLICY_DENIED"

TERMINAL_SUCCESS: FrozenSet[str] = frozenset({COMPLETED})

TERMINAL_FAILURE: FrozenSet[str] = frozenset({
    APPROVAL_EXPIRED,
    CANCELLED,
    PROVIDER_REJECTED,
    PROVIDER_TIMEOUT,
    TRANSPORT_FAILURE,
    PROTOCOL_FAILURE,
    COST_CEILING_EXCEEDED,
    POLICY_DENIED,
})

TERMINAL: FrozenSet[str] = TERMINAL_SUCCESS | TERMINAL_FAILURE

#: Every legal edge. Terminal states map to an empty set — deliberately.
TRANSITIONS: Dict[str, FrozenSet[str]] = {
    REQUESTED: frozenset({POLICY_EVALUATED, POLICY_DENIED, CANCELLED}),
    POLICY_EVALUATED: frozenset({APPROVAL_REQUIRED, APPROVED, POLICY_DENIED, CANCELLED}),
    APPROVAL_REQUIRED: frozenset({APPROVED, APPROVAL_EXPIRED, POLICY_DENIED, CANCELLED}),
    APPROVED: frozenset({DISPATCHING, APPROVAL_EXPIRED, CANCELLED}),
    DISPATCHING: frozenset({
        STREAMING, PROVIDER_REJECTED, TRANSPORT_FAILURE,
        PROVIDER_TIMEOUT, PROTOCOL_FAILURE, CANCELLED,
    }),
    STREAMING: frozenset({
        COMPLETED, CANCELLED, PROVIDER_REJECTED, PROVIDER_TIMEOUT,
        TRANSPORT_FAILURE, PROTOCOL_FAILURE, COST_CEILING_EXCEEDED,
    }),
    # --- terminal: no outgoing edges, so no cross-provider escape hatch ---
    COMPLETED: frozenset(),
    CANCELLED: frozenset(),
    APPROVAL_EXPIRED: frozenset(),
    PROVIDER_REJECTED: frozenset(),
    PROVIDER_TIMEOUT: frozenset(),
    TRANSPORT_FAILURE: frozenset(),
    PROTOCOL_FAILURE: frozenset(),
    COST_CEILING_EXCEEDED: frozenset(),
    POLICY_DENIED: frozenset(),
}

#: How a terminal state surfaces in the event graph.
BLOCKED_REASON_FOR: Dict[str, BlockedReason] = {
    APPROVAL_EXPIRED: "BLOCKED_APPROVAL_EXPIRED",
    PROVIDER_REJECTED: "BLOCKED_PROVIDER_REJECTED",
    PROVIDER_TIMEOUT: "BLOCKED_PROVIDER_TIMEOUT",
    TRANSPORT_FAILURE: "BLOCKED_TRANSPORT_FAILURE",
    PROTOCOL_FAILURE: "BLOCKED_PROTOCOL_FAILURE",
    COST_CEILING_EXCEEDED: "BLOCKED_COST_CEILING",
    POLICY_DENIED: "BLOCKED_POLICY_DENIED",
}


class IllegalTransition(RuntimeError):
    """An attempt to move along an edge the machine does not have."""


@dataclass
class ExecutionMachine:
    """Tracks one branch's execution. Records every transition for the audit."""

    state: ExecutionState = REQUESTED
    history: List[str] = field(default_factory=lambda: [REQUESTED])
    detail: str = ""

    def to(self, target: ExecutionState, detail: str = "") -> ExecutionState:
        allowed = TRANSITIONS.get(self.state)
        if allowed is None:
            raise IllegalTransition(f"unknown state {self.state!r}")
        if target not in allowed:
            raise IllegalTransition(
                f"illegal transition {self.state} -> {target}"
                + (f" ({detail})" if detail else "")
            )
        self.state = target
        self.history.append(target)
        if detail:
            self.detail = detail
        return target

    @property
    def is_terminal(self) -> bool:
        return self.state in TERMINAL

    @property
    def succeeded(self) -> bool:
        return self.state in TERMINAL_SUCCESS

    @property
    def blocked_reason(self) -> Optional[BlockedReason]:
        return BLOCKED_REASON_FOR.get(self.state)


def can_reach_other_provider(state: ExecutionState) -> bool:
    """True only if `state` has any outgoing edge at all.

    Used by tests to assert the ADR invariant: a terminal failure must not lead
    anywhere, so it can never lead to a different provider.
    """
    return bool(TRANSITIONS.get(state, frozenset()))


__all__ = [
    "APPROVAL_EXPIRED", "APPROVAL_REQUIRED", "APPROVED", "BLOCKED_REASON_FOR",
    "CANCELLED", "COMPLETED", "COST_CEILING_EXCEEDED", "DISPATCHING",
    "ExecutionMachine", "ExecutionState", "IllegalTransition", "POLICY_DENIED",
    "POLICY_EVALUATED", "PROTOCOL_FAILURE", "PROVIDER_REJECTED",
    "PROVIDER_TIMEOUT", "REQUESTED", "STREAMING", "TERMINAL",
    "TERMINAL_FAILURE", "TERMINAL_SUCCESS", "TRANSITIONS", "TRANSPORT_FAILURE",
    "can_reach_other_provider",
]
