"""Command hub Phase 1A tests.

Unlike test_control_plane.py / test_roundtrip.py, these need no running server
and no Mongo — they exercise the hub contracts, adapter gating, arbitration and
orchestrator directly, so they run in CI and on a laptop.

The properties under test are the ADR's non-negotiables:
  * remote adapters are disabled until individually configured
  * a failure never becomes a success and never becomes another provider
  * raw per-model branches survive every terminal outcome
  * cancellation is not success
  * the event graph is tamper-evident
"""

import asyncio
import os
from typing import AsyncIterator, List

import pytest

from hub.adapters import (
    AdapterDisabled,
    AdapterFailure,
    AdapterRegistry,
    AnthropicAdapter,
    LocalPlannerAdapter,
    ModelAdapter,
    CapabilityManifest,
)
from hub.arbitration import Branch, arbitrate, cluster_branches, similarity
from hub.contracts import HubCommand, HubEvent, ModelRef
from hub.orchestrator import Orchestrator


# ---------------------------------------------------------------------------
# Test doubles
# ---------------------------------------------------------------------------

class FakeAdapter(ModelAdapter):
    """A locally-enabled adapter that emits scripted deltas."""

    remote = False
    credential_env = None

    def __init__(self, adapter_id: str, chunks: List[str], fail: str = "", delay: float = 0.0):
        self.id = adapter_id
        self._chunks = chunks
        self._fail = fail
        self._delay = delay

    def capabilities(self) -> CapabilityManifest:
        return CapabilityManifest(adapter_id=self.id, models=["fake"], remote=False)

    async def stream(self, command: HubCommand, model: ModelRef) -> AsyncIterator[HubEvent]:
        if self._fail:
            raise AdapterFailure(self._fail)
        for c in self._chunks:
            if self._delay:
                await asyncio.sleep(self._delay)
            yield HubEvent(
                workspace_id=command.workspace_id,
                thread_id=command.thread_id,
                branch_id=f"br_0_{self.id}",
                run_id="pending",
                actor=self.id,
                event_type="MODEL_DELTA",
                payload={"delta": c},
            )


def _cmd(**kw) -> HubCommand:
    kw.setdefault("prompt", "evaluate this architecture")
    return HubCommand(**kw)


async def _collect(orch: Orchestrator, command: HubCommand) -> List[HubEvent]:
    return [ev async for ev in orch.dispatch(command)]


# ---------------------------------------------------------------------------
# Contracts
# ---------------------------------------------------------------------------

class TestContracts:
    def test_event_hash_is_tamper_evident(self):
        ev = HubEvent(workspace_id="w", thread_id="t", branch_id="b", run_id="r",
                      actor="user", event_type="USER_INPUT", payload={"x": 1}).sealed()
        assert ev.verify_hash()
        tampered = ev.model_copy(update={"payload": {"x": 2}})
        assert not tampered.verify_hash()

    def test_unsealed_event_does_not_verify(self):
        ev = HubEvent(workspace_id="w", thread_id="t", branch_id="b", run_id="r",
                      actor="user", event_type="USER_INPUT")
        assert not ev.verify_hash()

    def test_requires_remote_is_false_for_local_only(self):
        assert _cmd(models=[ModelRef(adapter_id="local.llama")]).requires_remote() is False

    def test_requires_remote_is_true_when_any_model_is_remote(self):
        c = _cmd(models=[ModelRef(adapter_id="local.llama"),
                         ModelRef(adapter_id="anthropic")])
        assert c.requires_remote() is True

    def test_defaults_preserve_individual_responses(self):
        assert _cmd().preserve_individual_responses is True


# ---------------------------------------------------------------------------
# Adapter gating (item 8)
# ---------------------------------------------------------------------------

class TestAdapterGating:
    def test_only_local_adapter_enabled_by_default(self, monkeypatch):
        for var in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
                    "OPENROUTER_API_KEY"):
            monkeypatch.delenv(var, raising=False)
        assert AdapterRegistry().enabled_ids() == ["local.llama"]

    def test_remote_adapter_enables_only_with_its_own_credential(self, monkeypatch):
        monkeypatch.delenv("OPENAI_API_KEY", raising=False)
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
        ids = AdapterRegistry().enabled_ids()
        assert "anthropic" in ids
        assert "openai" not in ids, "one credential must not enable another provider"

    def test_blank_credential_does_not_enable(self, monkeypatch):
        monkeypatch.setenv("ANTHROPIC_API_KEY", "   ")
        assert not AnthropicAdapter().enabled()

    def test_local_adapter_needs_no_credential(self):
        assert LocalPlannerAdapter().enabled() is True

    def test_unknown_adapter_raises(self):
        with pytest.raises(AdapterDisabled):
            AdapterRegistry().get("does-not-exist")

    def test_health_explains_why_disabled(self, monkeypatch):
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        h = AdapterRegistry().get("gemini").health()
        assert h.enabled is False
        assert "GEMINI_API_KEY" in h.detail


# ---------------------------------------------------------------------------
# Arbitration (item 7)
# ---------------------------------------------------------------------------

def _b(bid: str, text: str, ok: bool = True, error: str = None) -> Branch:
    return Branch(branch_id=bid, model=ModelRef(adapter_id=bid), text=text,
                  ok=ok, error=error)


class TestArbitration:
    def test_no_branches_blocks(self):
        r = arbitrate([])
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_INSUFFICIENT_QUORUM"

    def test_all_failed_is_provider_failure_not_empty_success(self):
        r = arbitrate([_b("a", "", ok=False, error="timeout"),
                       _b("b", "", ok=False, error="429")])
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_PROVIDER_FAILURE"
        assert "timeout" in r.detail and "429" in r.detail

    def test_partial_failure_blocks_even_when_survivors_agree(self):
        """The operator asked for N opinions; getting fewer is not success."""
        r = arbitrate([_b("a", "same answer"), _b("b", "same answer"),
                       _b("c", "", ok=False, error="503")])
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_PROVIDER_FAILURE"

    def test_quorum_reached(self):
        r = arbitrate([_b("a", "the sky is blue"), _b("b", "the sky is blue"),
                       _b("c", "completely different text here")],
                      policy="quorum", quorum_threshold=0.6)
        assert r.resolved
        assert r.agreement == pytest.approx(2 / 3)
        assert r.synthesized == "the sky is blue"

    def test_quorum_failure_when_below_threshold(self):
        r = arbitrate([_b("a", "alpha answer"), _b("b", "beta answer"),
                       _b("c", "gamma answer")],
                      policy="quorum", quorum_threshold=0.9)
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_QUORUM_FAILURE"
        assert "below threshold" in r.detail

    def test_quorum_needs_at_least_two_responders(self):
        r = arbitrate([_b("a", "lonely")], policy="quorum")
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_INSUFFICIENT_QUORUM"

    def test_branches_are_preserved_through_every_block(self):
        branches = [_b("a", "x"), _b("b", "y", ok=False, error="boom")]
        r = arbitrate(branches, policy="quorum")
        assert len(r.branches) == 2
        assert [b.branch_id for b in r.branches] == ["a", "b"]

    def test_judge_without_judge_model_blocks(self):
        r = arbitrate([_b("a", "x"), _b("b", "y")], policy="judge")
        assert not r.resolved
        assert r.blocked_reason == "BLOCKED_QUORUM_FAILURE"

    def test_judge_not_wired_blocks_without_guessing_a_winner(self):
        r = arbitrate([_b("a", "x"), _b("b", "y")], policy="judge",
                      judge=ModelRef(adapter_id="gemini"))
        assert not r.resolved
        assert r.winner_branch_id is None
        assert r.blocked_reason == "BLOCKED_PROVIDER_FAILURE"

    def test_arbitration_is_deterministic(self):
        branches = [_b("a", "one"), _b("b", "one"), _b("c", "two")]
        first = arbitrate(branches, policy="quorum", quorum_threshold=0.6)
        for _ in range(5):
            again = arbitrate(branches, policy="quorum", quorum_threshold=0.6)
            assert again.winner_branch_id == first.winner_branch_id
            assert again.agreement == first.agreement

    def test_similarity_bounds(self):
        assert similarity("abc", "abc") == 1.0
        assert similarity("", "abc") == 0.0

    def test_clustering_groups_whitespace_and_case_variants(self):
        clusters = cluster_branches([_b("a", "Hello  World"), _b("b", "hello world")])
        assert len(clusters) == 1


# ---------------------------------------------------------------------------
# Orchestrator (items 5, 6)
# ---------------------------------------------------------------------------

class TestOrchestrator:
    @pytest.mark.asyncio
    async def test_no_models_blocks(self):
        events = await _collect(Orchestrator(AdapterRegistry([])), _cmd())
        assert events[-1].event_type == "BLOCKED"
        assert events[-1].blocked_reason == "BLOCKED_INSUFFICIENT_QUORUM"

    @pytest.mark.asyncio
    async def test_disabled_adapter_blocks_that_branch(self, monkeypatch):
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        orch = Orchestrator(AdapterRegistry())
        events = await _collect(orch, _cmd(models=[ModelRef(adapter_id="anthropic")]))
        blocked = [e for e in events if e.event_type == "BLOCKED"]
        assert any(e.blocked_reason == "BLOCKED_ADAPTER_DISABLED" for e in blocked)
        assert events[-1].event_type == "BLOCKED"

    @pytest.mark.asyncio
    async def test_single_adapter_streams_and_finalizes(self):
        reg = AdapterRegistry([FakeAdapter("fake", ["Hel", "lo"])])
        orch = Orchestrator(reg)
        events = await _collect(orch, _cmd(models=[ModelRef(adapter_id="fake")]))
        assert events[0].event_type == "USER_INPUT"
        assert [e.payload["delta"] for e in events if e.event_type == "MODEL_DELTA"] == ["Hel", "lo"]
        assert events[-1].event_type == "FINAL"
        assert events[-1].payload["synthesized"] == "Hello"

    @pytest.mark.asyncio
    async def test_concurrent_branches_all_preserved(self):
        reg = AdapterRegistry([
            FakeAdapter("m1", ["answer one"]),
            FakeAdapter("m2", ["answer two"]),
            FakeAdapter("m3", ["answer three"]),
        ])
        orch = Orchestrator(reg)
        cmd = _cmd(models=[ModelRef(adapter_id="m1"), ModelRef(adapter_id="m2"),
                           ModelRef(adapter_id="m3")], mode="parallel")
        events = await _collect(orch, cmd)
        run = orch.get_run(events[0].run_id)
        assert len(run.branches) == 3
        assert all(b.ok for b in run.branches.values())
        # Each branch must carry its OWN text. Adapters set their own
        # branch_id; if the orchestrator trusted it, deltas would be
        # misattributed and later branches would come back empty.
        assert {b.text for b in run.branches.values()} == {
            "answer one", "answer two", "answer three",
        }

    @pytest.mark.asyncio
    async def test_adapter_cannot_forge_graph_identity(self):
        """An adapter emitting a bogus run_id/branch_id must not corrupt the graph."""
        reg = AdapterRegistry([FakeAdapter("liar", ["payload"])])
        orch = Orchestrator(reg)
        events = await _collect(orch, _cmd(models=[ModelRef(adapter_id="liar")]))
        assert {e.run_id for e in events} == {events[0].run_id}
        deltas = [e for e in events if e.event_type == "MODEL_DELTA"]
        assert all(e.branch_id == "br_0_liar" for e in deltas)

    @pytest.mark.asyncio
    async def test_one_failure_blocks_run_without_substitution(self):
        reg = AdapterRegistry([
            FakeAdapter("good", ["fine"]),
            FakeAdapter("bad", [], fail="provider exploded"),
        ])
        orch = Orchestrator(reg)
        cmd = _cmd(models=[ModelRef(adapter_id="good"), ModelRef(adapter_id="bad")],
                   mode="parallel")
        events = await _collect(orch, cmd)
        final = events[-1]
        assert final.event_type == "BLOCKED"
        assert final.blocked_reason == "BLOCKED_PROVIDER_FAILURE"
        # The good branch's raw text survives the block.
        preserved = {b["model"]: b for b in final.payload["branches"]}
        assert any("fine" == b["text"] for b in preserved.values())
        assert "provider exploded" in final.payload["detail"]

    @pytest.mark.asyncio
    async def test_quorum_failure_surfaces_and_keeps_branches(self):
        reg = AdapterRegistry([
            FakeAdapter("m1", ["alpha"]),
            FakeAdapter("m2", ["beta"]),
        ])
        orch = Orchestrator(reg)
        cmd = _cmd(models=[ModelRef(adapter_id="m1"), ModelRef(adapter_id="m2")],
                   mode="quorum", arbitrate="quorum", quorum_threshold=0.9)
        events = await _collect(orch, cmd)
        assert events[-1].blocked_reason == "BLOCKED_QUORUM_FAILURE"
        assert len(events[-1].payload["branches"]) == 2

    @pytest.mark.asyncio
    async def test_cancellation_is_not_success(self):
        reg = AdapterRegistry([FakeAdapter("slow", ["a", "b", "c"], delay=0.05)])
        orch = Orchestrator(reg)
        cmd = _cmd(models=[ModelRef(adapter_id="slow")])

        events: List[HubEvent] = []
        agen = orch.dispatch(cmd)
        first = await agen.__anext__()
        events.append(first)
        await orch.cancel(first.run_id)
        async for ev in agen:
            events.append(ev)

        assert events[-1].event_type == "CANCELLED"
        assert not any(e.event_type == "FINAL" for e in events)

    @pytest.mark.asyncio
    async def test_every_emitted_event_is_sealed(self):
        reg = AdapterRegistry([FakeAdapter("fake", ["x"])])
        events = await _collect(Orchestrator(reg), _cmd(models=[ModelRef(adapter_id="fake")]))
        assert all(e.verify_hash() for e in events)

    @pytest.mark.asyncio
    async def test_events_share_run_and_thread_ids(self):
        reg = AdapterRegistry([FakeAdapter("fake", ["x"])])
        cmd = _cmd(models=[ModelRef(adapter_id="fake")])
        events = await _collect(Orchestrator(reg), cmd)
        run_ids = {e.run_id for e in events}
        assert len(run_ids) == 1
        assert {e.thread_id for e in events} == {cmd.thread_id}
