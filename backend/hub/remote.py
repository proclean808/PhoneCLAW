"""One remote branch's execution, start to terminal state (Phase 1B).

This is where the state machine, approval binding, cost meter, retry
classifier, timeout and evidence capture actually meet. Reading top to bottom
gives the enforced order:

    REQUESTED → POLICY_EVALUATED → APPROVED → DISPATCHING → STREAMING → terminal

Every exit path seals evidence, including the failures. A branch that produced
partial text before dying keeps that text, marked incomplete.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Optional

from . import execution as ex
from .approval import ApprovalExpired, ApprovalInvalid, disclosure_hash_for
from .contracts import HubCommand, HubEvent, ModelRef, Provenance
from .cost import CostCeilingExceeded, PriceBook, UnpricedModel, UsageMeter
from .evidence import build_evidence
from .normalization import normalize
from .providers import anthropic as anth
from .providers.errors import ProtocolError, ProviderRejected, ProviderTimeout, TransportError
from .retry import backoff_seconds, classify_exception, classify_status
from .versioning import SchemaRejected


def disclosure_for(request: Any) -> dict:
    """The disclosure the operator saw. Must match what was approved."""
    body = anth.build_request_body(request)
    return {
        "adapter_id": request.provider_id,
        "model": request.model_id,
        "endpoint": anth.API_URL,
        "payload_bytes": len(str(body)),
        "message_count": len(request.messages),
        "system_present": bool(request.system),
        "data_leaves_device": True,
    }


@dataclass
class RemoteExecution:
    adapter: Any
    command: HubCommand
    model: ModelRef
    price_book: PriceBook
    idle_timeout_s: float = 30.0
    max_attempts: int = 3
    client_factory: Any = None
    url: Optional[str] = None

    machine: ex.ExecutionMachine = field(default_factory=ex.ExecutionMachine)
    text: str = ""
    attempts: int = 0
    _started: float = 0.0

    # -- event helpers -----------------------------------------------------

    def _event(self, event_type: str, payload: Any, blocked: Optional[str] = None) -> HubEvent:
        return HubEvent(
            workspace_id=self.command.workspace_id,
            thread_id=self.command.thread_id,
            branch_id="pending",   # orchestrator stamps the real identity
            run_id="pending",
            actor=self.model.adapter_id,
            event_type=event_type,          # type: ignore[arg-type]
            blocked_reason=blocked,          # type: ignore[arg-type]
            payload=payload,
            provenance=Provenance(provider=self.model.adapter_id,
                                  model=self.model.model, remote=True),
        )

    def _evidence_event(self, request: Any, meter: Optional[UsageMeter],
                        complete: bool, incomplete_reason: Optional[str],
                        http_status: Optional[int] = None,
                        stop_reason: Optional[str] = None) -> HubEvent:
        cost = None
        if meter is not None:
            try:
                cost = meter.cost_micros
            except UnpricedModel:
                cost = None
        ev = build_evidence(
            provider_id=request.provider_id,
            model_id=request.model_id,
            endpoint=self.url or anth.API_URL,
            request_hash=request.request_hash(),
            request_body=anth.build_request_body(request),
            request_headers=anth.redacted_headers(bool(self.adapter.enabled())),
            output_text=self.text,
            complete=complete,
            incomplete_reason=incomplete_reason,
            terminal_state=self.machine.state,
            http_status=http_status,
            stop_reason=stop_reason,
            input_tokens=meter.tokens_in if meter else 0,
            output_tokens=meter.tokens_out if meter else 0,
            cost_usd_micros=cost,
            duration_ms=int((time.monotonic() - self._started) * 1000),
            attempts=max(1, self.attempts),
        )
        return self._event("PROVIDER_EVIDENCE", ev.model_dump())

    def _terminal(self, state: str, detail: str) -> HubEvent:
        self.machine.to(state, detail)
        return self._event("BLOCKED", {"detail": detail, "state": state},
                           blocked=ex.BLOCKED_REASON_FOR.get(state))

    # -- main --------------------------------------------------------------

    async def run(self) -> AsyncIterator[HubEvent]:
        self._started = time.monotonic()

        # --- normalize (binds the request hash) ---
        try:
            request = normalize(self.command, self.model,
                                default_model_id=anth.resolve_model(None))
        except ValueError as e:
            yield self._terminal(ex.POLICY_DENIED, str(e))
            return

        self.machine.to(ex.POLICY_EVALUATED)

        # --- pricing must be known BEFORE approval ---
        # An unpriced model cannot carry a spend ceiling, so it can never be
        # legitimately authorized. Rejecting here (rather than after APPROVED)
        # keeps the state machine honest: nothing reaches APPROVED that could
        # not have had a bounded authorization in the first place.
        try:
            self.price_book.price_for(request.model_id)
        except UnpricedModel as e:
            yield self._terminal(ex.POLICY_DENIED, str(e))
            return

        # --- approval binding + expiry (item 8) ---
        auth = self.command.authorizations.get(self.model.key()) \
            or self.command.authorizations.get(f"{request.provider_id}:{request.model_id}")
        if auth is None:
            self.machine.to(ex.APPROVAL_REQUIRED)
            yield self._event(
                "APPROVAL_REQUIRED",
                {"detail": "no cost authorization bound for "
                           f"{request.provider_id}:{request.model_id}",
                 "disclosure": disclosure_for(request),
                 "request_hash": request.request_hash()},
                blocked="BLOCKED_APPROVAL_REQUIRED",
            )
            return

        self.machine.to(ex.APPROVAL_REQUIRED)
        try:
            auth.verify(request, disclosure_hash_for(disclosure_for(request)))
        except ApprovalExpired as e:
            yield self._terminal(ex.APPROVAL_EXPIRED, str(e))
            return
        except (ApprovalInvalid, SchemaRejected) as e:
            # A contract change between approval and dispatch lands here too:
            # the operator authorized a different wire contract, so the
            # approval no longer covers what is about to be sent.
            self.machine.to(ex.APPROVAL_EXPIRED, str(e))
            yield self._event("BLOCKED", {"detail": str(e), "state": self.machine.state},
                              blocked="BLOCKED_APPROVAL_INVALIDATED")
            return

        self.machine.to(ex.APPROVED)

        # --- cost meter, bounded by exactly what was authorized ---
        meter = UsageMeter(
            model_id=request.model_id,
            price_book=self.price_book,
            max_output_tokens=auth.maximum_output_tokens,
            max_cost_usd_micros=auth.maximum_cost_usd_micros,
        )

        api_key = self.adapter._api_key()
        last_detail = ""

        for attempt in range(1, self.max_attempts + 1):
            self.attempts = attempt
            if self.machine.state != ex.DISPATCHING:
                self.machine.to(ex.DISPATCHING)

            stream = anth.stream_messages(
                request, api_key,
                idle_timeout_s=self.idle_timeout_s,
                url=self.url or anth.API_URL,
                client_factory=self.client_factory,
            )
            saw_stream = False
            try:
                async for decoded in stream:
                    if not saw_stream:
                        self.machine.to(ex.STREAMING)
                        saw_stream = True
                    if decoded.kind == "text":
                        self.text += decoded.text
                        yield self._event("MODEL_DELTA", {"delta": decoded.text})
                    elif decoded.kind == "usage":
                        meter.set_totals(decoded.input_tokens, decoded.output_tokens)
                        yield self._event("USAGE", {
                            "tokens_in": meter.tokens_in,
                            "tokens_out": meter.tokens_out,
                            "cost_usd_micros": meter.cost_micros,
                        })
                    elif decoded.kind == "stop":
                        meter.set_totals(decoded.input_tokens, decoded.output_tokens)

                # Provider HTTP success is not semantic completion — the
                # decoder already asserted message_stop was seen.
                self.machine.to(ex.COMPLETED)
                yield self._evidence_event(request, meter, complete=True,
                                           incomplete_reason=None, http_status=200)
                yield self._event("FINAL", {"text": self.text, "complete": True})
                return

            except (asyncio.CancelledError, GeneratorExit):
                # Both paths must reach the provider. A caller that closes this
                # async generator (agen.aclose()) raises GeneratorExit here, and
                # without closing the inner stream the upstream connection would
                # linger until GC — the operator cancelled, so it must stop now.
                self.machine.to(ex.CANCELLED, "cancelled during streaming")
                raise

            except CostCeilingExceeded as e:
                self.machine.to(ex.COST_CEILING_EXCEEDED, str(e))
                yield self._evidence_event(request, meter, complete=False,
                                           incomplete_reason=str(e))
                yield self._event("BLOCKED", {"detail": str(e)},
                                  blocked="BLOCKED_COST_CEILING")
                return

            except ProviderRejected as e:
                decision = classify_status(e.status or 400, str(e), e.retry_after_seconds)
                last_detail = decision.detail
                if decision.retryable and attempt < self.max_attempts:
                    await asyncio.sleep(decision.retry_after_seconds
                                        or backoff_seconds(attempt))
                    continue
                yield self._evidence_event(request, meter, complete=False,
                                           incomplete_reason=last_detail,
                                           http_status=e.status)
                yield self._terminal(decision.terminal_state, last_detail)
                return

            except (ProtocolError, ProviderTimeout, TransportError) as e:
                decision = classify_exception(e)
                last_detail = decision.detail
                if decision.retryable and attempt < self.max_attempts:
                    await asyncio.sleep(backoff_seconds(attempt))
                    continue
                yield self._evidence_event(request, meter, complete=False,
                                           incomplete_reason=last_detail)
                yield self._terminal(decision.terminal_state, last_detail)
                return

            finally:
                # Every exit from this attempt — success, failure, retry via
                # `continue`, or cancellation — closes the provider connection.
                # One guarantee in one place beats five call sites.
                await stream.aclose()

        # Retries exhausted on a retryable class.
        yield self._evidence_event(request, meter, complete=False,
                                   incomplete_reason=last_detail)
        yield self._terminal(ex.TRANSPORT_FAILURE,
                             f"exhausted {self.max_attempts} attempts: {last_detail}")


__all__ = ["RemoteExecution", "disclosure_for"]
