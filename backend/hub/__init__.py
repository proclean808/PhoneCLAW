"""PlatFormula.ONE command hub (Phase 1A).

Extends the V1 control plane with multi-model orchestration contracts. It does
NOT change the V1 default execution policy: the local planner remains the
default reasoning path, remote adapters are reached only by explicit routing,
and no provider may silently substitute for another.

See adrs/0001-multi-chat-command-hub.md.
"""

from .contracts import (
    BlockedReason,
    ExecutionMode,
    HubCommand,
    HubEvent,
    HubEventType,
    ModelRef,
    SourceReference,
)

__all__ = [
    "BlockedReason",
    "ExecutionMode",
    "HubCommand",
    "HubEvent",
    "HubEventType",
    "ModelRef",
    "SourceReference",
]
