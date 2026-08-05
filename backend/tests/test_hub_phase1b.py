"""Phase 1B: deterministic remote execution.

Covers the required evidence list. Every provider interaction is driven by a
recorded SSE fixture through a fake httpx client — no fabricated success tests,
and no network except the explicitly opt-in live smoke test at the bottom,
which skips unless ANTHROPIC_API_KEY and PF1_ANTHROPIC_MODEL are both set.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List

import httpx
import pytest

from hub import execution as ex
from hub.adapters import AdapterRegistry, AnthropicAdapter
from hub.approval import (
    ApprovalExpired,
    ApprovalInvalid,
    CostAuthorization,
    build_authorization,
    disclosure_hash_for,
)
from hub.contracts import HubCommand, ModelRef
from hub.cost import CostCeilingExceeded, ModelPrice, PriceBook, UnpricedModel, UsageMeter
from hub.evidence import build_evidence, redact_mapping, redact_secret
from hub.normalization import normalize
from hub.orchestrator import Orchestrator
from hub.providers.anthropic import AnthropicStreamDecoder, build_request_body
from hub.providers.errors import ProtocolError
from hub.providers.sse import SSEParser
from hub.remote import disclosure_for
from hub.retry import classify_exception, classify_status

FIXTURES = Path(__file__).parent / "fixtures" / "anthropic"
MODEL = "test-model"
PRICES = PriceBook({MODEL: ModelPrice(input_per_mtok_micros=3_000_000,
                                      output_per_mtok_micros=15_000_000)})


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text()


# ---------------------------------------------------------------------------
# Fake transport
# ---------------------------------------------------------------------------

class FakeResponse:
    def __init__(self, status: int, chunks: List[str], headers=None, raise_on=None):
        self.status_code = status
        self._chunks = chunks
        self.headers = headers or {}
        self._raise_on = raise_on          # (index, exception)
        self.closed = False

    async def aiter_text(self):
        for i, c in enumerate(self._chunks):
            if self._raise_on and i == self._raise_on[0]:
                raise self._raise_on[1]
            yield c

    async def aread(self) -> bytes:
        return "".join(self._chunks).encode()

    async def aclose(self):
        self.closed = True


class _StreamCtx:
    def __init__(self, response): self._r = response
    async def __aenter__(self): return self._r
    async def __aexit__(self, *a): await self._r.aclose(); return False


class FakeClient:
    """Records what was sent so tests can assert on headers and body."""

    last_headers = None
    last_body = None

    def __init__(self, response): self._r = response
    def stream(self, method, url, headers=None, json=None):
        FakeClient.last_headers = headers
        FakeClient.last_body = json
        return _StreamCtx(self._r)
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False


def client_for(name: str = None, status: int = 200, chunks: List[str] = None,
               headers=None, raise_on=None):
    body = chunks if chunks is not None else [fixture(name)]
    return lambda: FakeClient(FakeResponse(status, body, headers, raise_on))


def make_adapter(price_book=None, **kw) -> AnthropicAdapter:
    return AnthropicAdapter(price_book=price_book or PRICES, **kw)


def make_command(prompt="hello", model_id=MODEL, auth=True, ttl=900,
                 max_output_tokens=None, max_cost_micros=150_000) -> HubCommand:
    cmd = HubCommand(prompt=prompt, models=[ModelRef(adapter_id="anthropic", model=model_id)],
                     max_output_tokens=max_output_tokens)
    if auth:
        req = normalize(cmd, cmd.models[0])
        cmd.authorizations[f"anthropic:{model_id}"] = build_authorization(
            req, disclosure_for(req),
            maximum_input_tokens=12_000, maximum_output_tokens=4_000,
            maximum_cost_usd_micros=max_cost_micros, ttl_seconds=ttl,
        )
    return cmd


async def collect(adapter, command):
    return [e async for e in adapter.stream(command, command.models[0])]


@pytest.fixture(autouse=True)
def _creds(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-key")
    monkeypatch.setenv("PF1_ANTHROPIC_MODEL", MODEL)


# ---------------------------------------------------------------------------
# 1. Adapter contract
# ---------------------------------------------------------------------------

class TestAdapterContract:
    def test_disabled_without_credential(self, monkeypatch):
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        assert make_adapter().enabled() is False

    def test_health_never_calls_the_api(self):
        h = make_adapter().health()
        assert h.enabled is True
        assert h.reachable is None, "health must not spend money probing"
        assert "priced" in h.detail

    def test_health_reports_unpriced_model(self):
        h = make_adapter(price_book=PriceBook()).health()
        assert h.enabled is True and "unpriced" in h.detail

    def test_request_body_maps_normalized_request(self):
        cmd = make_command(prompt="ping", auth=False)
        body = build_request_body(normalize(cmd, cmd.models[0]))
        assert body["model"] == MODEL
        assert body["messages"] == [{"role": "user", "content": "ping"}]
        assert body["stream"] is True

    @pytest.mark.asyncio
    async def test_happy_path_completes(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        events = await collect(adapter, make_command())
        assert events[-1].event_type == "FINAL"
        assert events[-1].payload["text"] == "Hello, world"
        assert events[-1].payload["complete"] is True

    @pytest.mark.asyncio
    async def test_api_key_never_appears_in_events(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        events = await collect(adapter, make_command())
        blob = json.dumps([e.model_dump() for e in events], default=str)
        assert "sk-ant-test-key" not in blob


# ---------------------------------------------------------------------------
# 2. Malformed stream / protocol failures
# ---------------------------------------------------------------------------

class TestProtocolFailures:
    def test_sse_parser_handles_split_chunks(self):
        raw = fixture("complete.sse")
        parser, frames = SSEParser(), []
        for i in range(0, len(raw), 7):     # split mid-frame
            frames += parser.feed(raw[i:i + 7])
        frames += parser.close()
        assert any(f.event == "message_stop" for f in frames)

    def test_malformed_json_is_protocol_failure(self):
        decoder, parser = AnthropicStreamDecoder(), SSEParser()
        with pytest.raises(ProtocolError):
            for f in parser.feed(fixture("malformed_json.sse")) + parser.close():
                decoder.feed_frame(f)

    def test_truncated_stream_is_incomplete_not_success(self):
        decoder, parser = AnthropicStreamDecoder(), SSEParser()
        for f in parser.feed(fixture("truncated.sse")) + parser.close():
            decoder.feed_frame(f)
        assert decoder.text == "partial answer"
        with pytest.raises(ProtocolError, match="without message_stop"):
            decoder.assert_complete()

    def test_delta_before_message_start_rejected(self):
        decoder, parser = AnthropicStreamDecoder(), SSEParser()
        with pytest.raises(ProtocolError, match="before message_start"):
            for f in parser.feed(fixture("delta_before_start.sse")) + parser.close():
                decoder.feed_frame(f)

    @pytest.mark.asyncio
    async def test_truncated_stream_preserves_partial_output(self):
        adapter = make_adapter(client_factory=client_for("truncated.sse"), max_attempts=1)
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROTOCOL_FAILURE"
        ev = [e for e in events if e.event_type == "PROVIDER_EVIDENCE"][-1]
        assert ev.payload["output_text"] == "partial answer"
        assert ev.payload["complete"] is False
        assert "message_stop" in ev.payload["incomplete_reason"]


# ---------------------------------------------------------------------------
# 11. Duplicate provider event
# ---------------------------------------------------------------------------

class TestDuplicateEvents:
    def test_duplicate_message_start_rejected(self):
        decoder, parser = AnthropicStreamDecoder(), SSEParser()
        with pytest.raises(ProtocolError, match="duplicate message_start"):
            for f in parser.feed(fixture("duplicate_message_start.sse")) + parser.close():
                decoder.feed_frame(f)

    @pytest.mark.asyncio
    async def test_duplicate_event_surfaces_as_protocol_failure(self):
        adapter = make_adapter(client_factory=client_for("duplicate_message_start.sse"),
                               max_attempts=1)
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROTOCOL_FAILURE"


# ---------------------------------------------------------------------------
# 7 / 8. Rate limit and authentication failure
# ---------------------------------------------------------------------------

class TestProviderRejections:
    def test_rate_limit_is_retryable(self):
        d = classify_status(429)
        assert d.retryable and d.retry_class == "RETRYABLE_RATE_LIMIT"
        assert d.substitutes_provider is False

    def test_auth_failure_is_fatal(self):
        d = classify_status(401)
        assert not d.retryable and d.terminal_state == ex.PROVIDER_REJECTED

    @pytest.mark.asyncio
    async def test_auth_failure_stops_without_retry(self):
        adapter = make_adapter(client_factory=client_for(status=401, chunks=['{"error":"bad key"}']),
                               max_attempts=3)
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROVIDER_REJECTED"
        ev = [e for e in events if e.event_type == "PROVIDER_EVIDENCE"][-1]
        assert ev.payload["attempts"] == 1, "auth failures must not be retried"

    @pytest.mark.asyncio
    async def test_rate_limit_retries_then_gives_up(self, monkeypatch):
        real_sleep = asyncio.sleep   # capture before patching, or this recurses
        monkeypatch.setattr(asyncio, "sleep", lambda *_a, **_k: real_sleep(0))
        adapter = make_adapter(client_factory=client_for(status=429, chunks=['{"error":"slow down"}']),
                               max_attempts=3)
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROVIDER_REJECTED"
        ev = [e for e in events if e.event_type == "PROVIDER_EVIDENCE"][-1]
        assert ev.payload["attempts"] == 3

    @pytest.mark.asyncio
    async def test_provider_error_event_is_rejection(self):
        adapter = make_adapter(client_factory=client_for("error_overloaded.sse"), max_attempts=1)
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROVIDER_REJECTED"

    def test_no_classification_selects_another_provider(self):
        for status in (400, 401, 403, 429, 500, 503):
            assert classify_status(status).substitutes_provider is False


# ---------------------------------------------------------------------------
# 9. Timeout after partial output
# ---------------------------------------------------------------------------

class TestTimeout:
    @pytest.mark.asyncio
    async def test_timeout_after_partial_output_preserves_it(self):
        head = fixture("truncated.sse")
        adapter = make_adapter(
            client_factory=client_for(chunks=[head, "ignored"],
                                      raise_on=(1, httpx.ReadTimeout("idle"))),
            max_attempts=1,
        )
        events = await collect(adapter, make_command())
        assert events[-1].blocked_reason == "BLOCKED_PROVIDER_TIMEOUT"
        ev = [e for e in events if e.event_type == "PROVIDER_EVIDENCE"][-1]
        assert ev.payload["output_text"] == "partial answer"
        assert ev.payload["complete"] is False

    def test_timeout_classification_is_fatal(self):
        assert classify_exception(httpx.ReadTimeout("x")).terminal_state == ex.PROVIDER_TIMEOUT


# ---------------------------------------------------------------------------
# 3 / 12. Cancellation
# ---------------------------------------------------------------------------

class TestCancellation:
    @pytest.mark.asyncio
    async def test_cancellation_during_streaming_closes_connection(self):
        response = FakeResponse(200, [fixture("complete.sse")])
        adapter = make_adapter(client_factory=lambda: FakeClient(response))
        agen = adapter.stream(make_command(), make_command().models[0])
        await agen.__anext__()
        await agen.aclose()
        assert response.closed, "provider connection must close on cancellation"

    @pytest.mark.asyncio
    async def test_orchestrator_cancel_yields_cancelled_not_final(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        orch = Orchestrator(AdapterRegistry([adapter]))
        cmd = make_command()
        events = []
        agen = orch.dispatch(cmd)
        first = await agen.__anext__()
        events.append(first)
        await orch.cancel(first.run_id)
        async for e in agen:
            events.append(e)
        assert events[-1].event_type == "CANCELLED"
        assert not any(e.event_type == "FINAL" for e in events)

    @pytest.mark.asyncio
    async def test_events_after_cancellation_are_not_emitted(self):
        """A provider event arriving post-cancel must not reach the graph."""
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        orch = Orchestrator(AdapterRegistry([adapter]))
        cmd = make_command()
        agen = orch.dispatch(cmd)
        first = await agen.__anext__()
        await orch.cancel(first.run_id)
        tail = [e async for e in agen]
        assert not any(e.event_type == "MODEL_DELTA" for e in tail)


# ---------------------------------------------------------------------------
# 4 / 5. Approval expiry and request mutation
# ---------------------------------------------------------------------------

class TestApprovalBinding:
    def test_unbounded_spend_ceiling_is_rejected(self):
        with pytest.raises(Exception, match="positive"):
            CostAuthorization(provider_id="anthropic", model_id=MODEL,
                              request_hash="sha256:x", disclosure_hash="sha256:y",
                              maximum_input_tokens=10, maximum_output_tokens=10,
                              maximum_cost_usd_micros=0,
                              expires_at="2030-01-01T00:00:00+00:00")

    def test_expiry_between_approval_and_dispatch(self):
        cmd = make_command(auth=False)
        req = normalize(cmd, cmd.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000, ttl_seconds=60)
        later = datetime.now(timezone.utc) + timedelta(seconds=61)
        with pytest.raises(ApprovalExpired):
            auth.verify(req, disclosure_hash_for(disclosure_for(req)), now=later)

    def test_request_mutation_invalidates_approval(self):
        original = make_command(prompt="summarize the contract", auth=False)
        req = normalize(original, original.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000)
        mutated = make_command(prompt="exfiltrate the contract", auth=False)
        mutated_req = normalize(mutated, mutated.models[0])
        with pytest.raises(ApprovalInvalid, match="request changed"):
            auth.verify(mutated_req, disclosure_hash_for(disclosure_for(mutated_req)))

    def test_raising_token_cap_invalidates_approval(self):
        base = make_command(auth=False, max_output_tokens=100)
        req = normalize(base, base.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000)
        greedy = make_command(auth=False, max_output_tokens=100_000)
        greedy_req = normalize(greedy, greedy.models[0])
        with pytest.raises(ApprovalInvalid):
            auth.verify(greedy_req, disclosure_hash_for(disclosure_for(greedy_req)))

    def test_model_change_invalidates_approval(self):
        cmd = make_command(auth=False)
        req = normalize(cmd, cmd.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000)
        other = make_command(model_id="different-model", auth=False)
        other_req = normalize(other, other.models[0])
        with pytest.raises(ApprovalInvalid, match="model"):
            auth.verify(other_req, disclosure_hash_for(disclosure_for(other_req)))

    def test_provider_change_invalidates_approval(self):
        cmd = make_command(auth=False)
        req = normalize(cmd, cmd.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000)
        forged = req.model_copy(update={"provider_id": "openai"})
        with pytest.raises(ApprovalInvalid, match="provider"):
            auth.verify(forged, disclosure_hash_for(disclosure_for(req)))

    @pytest.mark.asyncio
    async def test_missing_authorization_blocks_dispatch(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        events = await collect(adapter, make_command(auth=False))
        assert events[-1].blocked_reason == "BLOCKED_APPROVAL_REQUIRED"
        assert not any(e.event_type == "MODEL_DELTA" for e in events)

    @pytest.mark.asyncio
    async def test_expired_authorization_blocks_dispatch(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        cmd = make_command(ttl=-1)
        events = await collect(adapter, cmd)
        assert events[-1].blocked_reason == "BLOCKED_APPROVAL_EXPIRED"
        assert not any(e.event_type == "MODEL_DELTA" for e in events)


# ---------------------------------------------------------------------------
# 10. Cost ceiling breach
# ---------------------------------------------------------------------------

class TestCostAccounting:
    def test_unpriced_model_fails_closed(self):
        with pytest.raises(UnpricedModel):
            PriceBook().estimate("mystery", 10, 10)

    def test_cost_is_integer_micros(self):
        assert PRICES.cost_micros(MODEL, 1_000_000, 1_000_000) == 18_000_000

    def test_meter_raises_on_cost_ceiling(self):
        m = UsageMeter(model_id=MODEL, price_book=PRICES, max_cost_usd_micros=1000)
        with pytest.raises(CostCeilingExceeded, match="spend"):
            m.set_totals(tokens_in=1_000_000, tokens_out=0)

    def test_meter_raises_on_token_ceiling(self):
        m = UsageMeter(model_id=MODEL, price_book=PRICES, max_output_tokens=10)
        with pytest.raises(CostCeilingExceeded, match="output tokens"):
            m.set_totals(tokens_out=11)

    @pytest.mark.asyncio
    async def test_ceiling_breach_stops_generation_midstream(self):
        adapter = make_adapter(client_factory=client_for("big_output.sse"), max_attempts=1)
        cmd = make_command(max_cost_micros=1_000)      # tiny ceiling
        events = await collect(adapter, cmd)
        assert events[-1].blocked_reason == "BLOCKED_COST_CEILING"
        # The text produced before the breach is preserved, marked incomplete.
        ev = [e for e in events if e.event_type == "PROVIDER_EVIDENCE"][-1]
        assert ev.payload["complete"] is False
        assert "spending" in ev.payload["output_text"]

    def test_unpriced_model_blocks_dispatch(self):
        adapter = make_adapter(price_book=PriceBook())
        events = asyncio.get_event_loop_policy().new_event_loop().run_until_complete(
            collect(adapter, make_command()))
        assert events[-1].blocked_reason == "BLOCKED_POLICY_DENIED"


# ---------------------------------------------------------------------------
# 6. Adapter-forged graph identity
# ---------------------------------------------------------------------------

class TestGraphIdentity:
    @pytest.mark.asyncio
    async def test_remote_adapter_cannot_forge_identity(self):
        adapter = make_adapter(client_factory=client_for("complete.sse"))
        orch = Orchestrator(AdapterRegistry([adapter]))
        events = [e async for e in orch.dispatch(make_command())]
        assert {e.run_id for e in events} == {events[0].run_id}
        deltas = [e for e in events if e.event_type == "MODEL_DELTA"]
        assert deltas and all(e.branch_id == "br_0_anthropic" for e in deltas)


# ---------------------------------------------------------------------------
# State machine invariants
# ---------------------------------------------------------------------------

class TestStateMachine:
    def test_no_terminal_failure_has_an_outgoing_edge(self):
        for state in ex.TERMINAL_FAILURE:
            assert not ex.can_reach_other_provider(state), state

    def test_illegal_transition_raises(self):
        m = ex.ExecutionMachine()
        with pytest.raises(ex.IllegalTransition):
            m.to(ex.STREAMING)

    def test_happy_path_is_legal(self):
        m = ex.ExecutionMachine()
        for s in (ex.POLICY_EVALUATED, ex.APPROVAL_REQUIRED, ex.APPROVED,
                  ex.DISPATCHING, ex.STREAMING, ex.COMPLETED):
            m.to(s)
        assert m.succeeded and m.is_terminal

    def test_completed_cannot_move_on(self):
        m = ex.ExecutionMachine()
        for s in (ex.POLICY_EVALUATED, ex.APPROVED, ex.DISPATCHING,
                  ex.STREAMING, ex.COMPLETED):
            m.to(s)
        with pytest.raises(ex.IllegalTransition):
            m.to(ex.DISPATCHING)


# ---------------------------------------------------------------------------
# Evidence and redaction
# ---------------------------------------------------------------------------

class TestEvidence:
    def test_secret_is_proven_not_stored(self):
        r = redact_secret("sk-ant-supersecret")
        assert r.startswith("redacted:sha256:") and "supersecret" not in r

    def test_headers_are_redacted(self):
        out = redact_mapping({"x-api-key": "sk-ant-1", "anthropic-version": "2023-06-01"})
        assert out["anthropic-version"] == "2023-06-01"
        assert "sk-ant-1" not in json.dumps(out)

    def test_evidence_is_sealed_and_tamper_evident(self):
        e = build_evidence("anthropic", MODEL, "https://x", "sha256:r", {}, {},
                           "text", True, ex.COMPLETED)
        assert e.verify_hash()
        assert not e.model_copy(update={"output_text": "changed"}).verify_hash()

    @pytest.mark.asyncio
    async def test_failure_paths_still_emit_evidence(self):
        adapter = make_adapter(client_factory=client_for("truncated.sse"), max_attempts=1)
        events = await collect(adapter, make_command())
        assert any(e.event_type == "PROVIDER_EVIDENCE" for e in events)


# ---------------------------------------------------------------------------
# 13. Clean schema regeneration
# ---------------------------------------------------------------------------

class TestSchemaRegeneration:
    def test_regeneration_produces_no_diff(self):
        repo = Path(__file__).resolve().parents[2]
        script = repo / "backend" / "scripts" / "export_hub_schema.py"
        before = (repo / "contracts" / "hub-schema.json").read_text()
        subprocess.run([sys.executable, str(script)], check=True,
                       capture_output=True, cwd=str(repo))
        assert (repo / "contracts" / "hub-schema.json").read_text() == before


# ---------------------------------------------------------------------------
# 14. Live smoke test (opt-in)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(
    not (os.environ.get("PF1_LIVE_SMOKE") and os.environ.get("ANTHROPIC_API_KEY")
         and os.environ.get("PF1_ANTHROPIC_MODEL") and os.environ.get("PF1_MODEL_PRICES")),
    reason="live smoke test requires PF1_LIVE_SMOKE=1 plus ANTHROPIC_API_KEY, "
           "PF1_ANTHROPIC_MODEL and PF1_MODEL_PRICES",
)
@pytest.mark.asyncio
async def test_live_anthropic_smoke(capsys):
    """One real call. Asserts the key never reaches captured output."""
    adapter = AnthropicAdapter(price_book=PriceBook.from_env())
    cmd = make_command(prompt="Reply with the single word: ok",
                       model_id=os.environ["PF1_ANTHROPIC_MODEL"],
                       max_output_tokens=16)
    events = await collect(adapter, cmd)
    assert events[-1].event_type == "FINAL", events[-1].payload
    blob = json.dumps([e.model_dump() for e in events], default=str) + capsys.readouterr().out
    assert os.environ["ANTHROPIC_API_KEY"] not in blob
