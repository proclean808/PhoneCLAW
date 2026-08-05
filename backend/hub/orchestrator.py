"""Concurrent dispatch, streaming and cancellation (Phase 1A items 5, 6, 7).

Bounded concurrency, not "fire every model". Each selected model becomes one
branch; branches stream independently into a single ordered event queue so the
UI can render panes as deltas arrive. Every raw branch is preserved in the event
graph regardless of what arbitration later decides.

Cancellation is cooperative and immediate: `cancel(run_id)` cancels the
in-flight adapter tasks and emits a terminal CANCELLED event. A cancelled run is
never reported as success.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import AsyncIterator, Callable, Dict, List, Optional

from .adapters import AdapterDisabled, AdapterFailure, AdapterRegistry
from .arbitration import Arbitration, Branch, arbitrate
from .contracts import HubCommand, HubEvent, ModelRef, Provenance, _uid

DEFAULT_MAX_CONCURRENCY = 4
_SENTINEL = object()


@dataclass
class RunState:
    run_id: str
    command: HubCommand
    branches: Dict[str, Branch] = field(default_factory=dict)
    events: List[HubEvent] = field(default_factory=list)
    cancelled: bool = False
    arbitration: Optional[Arbitration] = None
    tasks: List[asyncio.Task] = field(default_factory=list)


class Orchestrator:
    """Owns in-flight runs. One instance per process."""

    def __init__(
        self,
        registry: Optional[AdapterRegistry] = None,
        max_concurrency: int = DEFAULT_MAX_CONCURRENCY,
        sink: Optional[Callable[[HubEvent], "asyncio.Future | None"]] = None,
    ) -> None:
        self.registry = registry or AdapterRegistry()
        self.max_concurrency = max_concurrency
        self._runs: Dict[str, RunState] = {}
        self._sink = sink

    # -- lifecycle ---------------------------------------------------------

    def get_run(self, run_id: str) -> Optional[RunState]:
        return self._runs.get(run_id)

    async def cancel(self, run_id: str) -> bool:
        run = self._runs.get(run_id)
        if not run or run.cancelled:
            return False
        run.cancelled = True
        for t in run.tasks:
            if not t.done():
                t.cancel()
        return True

    # -- dispatch ----------------------------------------------------------

    async def dispatch(self, command: HubCommand) -> AsyncIterator[HubEvent]:
        """Run `command`, yielding events as they occur.

        Terminates with exactly one of FINAL, BLOCKED or CANCELLED.
        """
        run_id = _uid("run")
        run = RunState(run_id=run_id, command=command)
        self._runs[run_id] = run

        queue: asyncio.Queue = asyncio.Queue()

        def emit(event: HubEvent) -> HubEvent:
            sealed = event.sealed()
            run.events.append(sealed)
            return sealed

        # The user's turn is the graph root for this run.
        root = emit(
            HubEvent(
                workspace_id=command.workspace_id,
                thread_id=command.thread_id,
                branch_id="root",
                run_id=run_id,
                parent_event_id=command.parent_event_id,
                actor="user",
                event_type="USER_INPUT",
                payload={"prompt": command.prompt, "mode": command.mode},
            )
        )
        yield root

        models = command.models or []
        if not models:
            yield emit(
                HubEvent(
                    workspace_id=command.workspace_id,
                    thread_id=command.thread_id,
                    branch_id="root",
                    run_id=run_id,
                    parent_event_id=root.event_id,
                    actor="hub",
                    event_type="BLOCKED",
                    blocked_reason="BLOCKED_INSUFFICIENT_QUORUM",
                    payload={"detail": "no models were selected"},
                )
            )
            return

        semaphore = asyncio.Semaphore(self.max_concurrency)

        async def run_branch(model: ModelRef, branch_id: str) -> None:
            started = time.monotonic()
            async with semaphore:
                if run.cancelled:
                    return
                try:
                    adapter = self.registry.get(model.adapter_id)
                except AdapterDisabled as e:
                    await queue.put(
                        self._branch_blocked(
                            run, root, branch_id, model,
                            "BLOCKED_ADAPTER_DISABLED", str(e),
                        )
                    )
                    return

                if not adapter.enabled():
                    await queue.put(
                        self._branch_blocked(
                            run, root, branch_id, model,
                            "BLOCKED_ADAPTER_DISABLED",
                            adapter.health().detail,
                        )
                    )
                    return

                branch_stream = adapter.stream(command, model)
                try:
                    async for ev in branch_stream:
                        if run.cancelled:
                            return
                        # The orchestrator is the authority on graph identity.
                        # An adapter cannot know its run_id or branch_id, so
                        # whatever it set is overwritten — otherwise deltas get
                        # attributed to the wrong branch.
                        await queue.put(emit(ev.model_copy(update={
                            "run_id": run_id,
                            "branch_id": branch_id,
                            "workspace_id": command.workspace_id,
                            "thread_id": command.thread_id,
                            "parent_event_id": ev.parent_event_id or root.event_id,
                        })))
                    elapsed = int((time.monotonic() - started) * 1000)
                    run.branches[branch_id] = Branch(
                        branch_id=branch_id, model=model,
                        text=self._branch_text(run, branch_id),
                        ok=True, latency_ms=elapsed,
                    )
                except asyncio.CancelledError:
                    raise
                except (AdapterFailure, AdapterDisabled) as e:
                    await queue.put(
                        self._branch_blocked(
                            run, root, branch_id, model,
                            "BLOCKED_PROVIDER_FAILURE", str(e),
                        )
                    )
                except Exception as e:  # noqa: BLE001 — must not become a silent success
                    await queue.put(
                        self._branch_blocked(
                            run, root, branch_id, model,
                            "BLOCKED_PROVIDER_FAILURE",
                            f"{type(e).__name__}: {e}",
                        )
                    )
                finally:
                    # Propagate closure down to the adapter and its provider
                    # connection, including the early `return` on cancellation.
                    await branch_stream.aclose()

        for i, model in enumerate(models):
            branch_id = f"br_{i}_{model.adapter_id}"
            run.tasks.append(asyncio.create_task(run_branch(model, branch_id)))

        async def close_queue() -> None:
            await asyncio.gather(*run.tasks, return_exceptions=True)
            await queue.put(_SENTINEL)

        closer = asyncio.create_task(close_queue())

        try:
            while True:
                item = await queue.get()
                if item is _SENTINEL:
                    break
                yield item
        finally:
            if not closer.done():
                closer.cancel()

        if run.cancelled:
            yield emit(
                HubEvent(
                    workspace_id=command.workspace_id,
                    thread_id=command.thread_id,
                    branch_id="root",
                    run_id=run_id,
                    parent_event_id=root.event_id,
                    actor="hub",
                    event_type="CANCELLED",
                    payload={"detail": "run cancelled by operator"},
                )
            )
            return

        ordered = [run.branches[f"br_{i}_{m.adapter_id}"]
                   for i, m in enumerate(models)
                   if f"br_{i}_{m.adapter_id}" in run.branches]
        result = arbitrate(
            ordered,
            policy=command.arbitrate,
            quorum_threshold=command.quorum_threshold,
            judge=command.judge,
        )
        run.arbitration = result

        if not result.resolved:
            yield emit(
                HubEvent(
                    workspace_id=command.workspace_id,
                    thread_id=command.thread_id,
                    branch_id="root",
                    run_id=run_id,
                    parent_event_id=root.event_id,
                    actor="hub",
                    event_type="BLOCKED",
                    blocked_reason=result.blocked_reason,
                    payload={
                        "detail": result.detail,
                        "agreement": result.agreement,
                        "clusters": result.clusters,
                        # Raw branches survive the block (item 6).
                        "branches": [
                            {"branch_id": b.branch_id, "model": b.model.key(),
                             "ok": b.ok, "error": b.error, "text": b.text}
                            for b in result.branches
                        ],
                    },
                )
            )
            return

        yield emit(
            HubEvent(
                workspace_id=command.workspace_id,
                thread_id=command.thread_id,
                branch_id="root",
                run_id=run_id,
                parent_event_id=root.event_id,
                actor="hub",
                event_type="FINAL",
                payload={
                    "winner_branch_id": result.winner_branch_id,
                    "synthesized": result.synthesized,
                    "agreement": result.agreement,
                    "detail": result.detail,
                },
            )
        )

    # -- helpers -----------------------------------------------------------

    def _branch_text(self, run: RunState, branch_id: str) -> str:
        return "".join(
            str(e.payload.get("delta", "") if isinstance(e.payload, dict) else "")
            for e in run.events
            if e.branch_id == branch_id and e.event_type == "MODEL_DELTA"
        )

    def _branch_blocked(
        self,
        run: RunState,
        root: HubEvent,
        branch_id: str,
        model: ModelRef,
        reason: str,
        detail: str,
    ) -> HubEvent:
        """Record a failed branch. It still becomes a preserved branch."""
        run.branches[branch_id] = Branch(
            branch_id=branch_id, model=model, ok=False,
            error=detail, blocked_reason=reason,  # type: ignore[arg-type]
        )
        ev = HubEvent(
            workspace_id=run.command.workspace_id,
            thread_id=run.command.thread_id,
            branch_id=branch_id,
            run_id=run.run_id,
            parent_event_id=root.event_id,
            actor=model.adapter_id,
            event_type="BLOCKED",
            blocked_reason=reason,  # type: ignore[arg-type]
            payload={"detail": detail, "model": model.key()},
            provenance=Provenance(provider=model.adapter_id, model=model.model,
                                  remote=not model.adapter_id.startswith("local.")),
        ).sealed()
        run.events.append(ev)
        return ev


__all__ = ["Orchestrator", "RunState", "DEFAULT_MAX_CONCURRENCY"]
