"""Phase 1C-0: contract versioning foundation.

Covers the seven required cases: missing version, unsupported major, newer
minor, unknown security enum, unknown informational enum, schema changed after
approval, and byte-identical export.

The load-bearing property is that `gate()` runs *before* deserialization into
an execution object, so a rejected payload never reaches the state machine.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict

import pytest

from hub import versioning as v
from hub.adapters import AnthropicAdapter, CapabilityManifest
from hub.approval import build_authorization
from hub.contracts import HubCommand, HubEvent, ModelRef
from hub.cost import ModelPrice, PriceBook
from hub.evidence import build_evidence
from hub.normalization import normalize
from hub.remote import disclosure_for

MODEL = "test-model"
PRICES = PriceBook({MODEL: ModelPrice(input_per_mtok_micros=3_000_000,
                                      output_per_mtok_micros=15_000_000)})


def a_command(**kw) -> HubCommand:
    kw.setdefault("prompt", "hello")
    kw.setdefault("models", [ModelRef(adapter_id="anthropic", model=MODEL)])
    return HubCommand(**kw)


def payload(**overrides) -> Dict[str, Any]:
    raw = json.loads(a_command().model_dump_json())
    raw.update(overrides)
    return raw


# ---------------------------------------------------------------------------
# 1. Version present on every root object
# ---------------------------------------------------------------------------

class TestVersionPresence:
    def test_command_carries_version(self):
        assert a_command().schema_version.major == v.SCHEMA_MAJOR

    def test_event_carries_version(self):
        ev = HubEvent(workspace_id="w", thread_id="t", branch_id="b", run_id="r",
                      actor="user", event_type="USER_INPUT")
        assert ev.schema_version.minor == v.SCHEMA_MINOR

    def test_approval_carries_version_and_fingerprint(self):
        cmd = a_command()
        req = normalize(cmd, cmd.models[0])
        auth = build_authorization(req, disclosure_for(req), 10, 10, 1000)
        assert auth.schema_version.major == v.SCHEMA_MAJOR
        assert auth.schema_fingerprint == v.schema_fingerprint()

    def test_capability_manifest_carries_version(self):
        assert CapabilityManifest(adapter_id="x").schema_version.major == v.SCHEMA_MAJOR

    def test_evidence_carries_version_and_fingerprint(self):
        e = build_evidence("anthropic", MODEL, "https://x", "sha256:r", {}, {},
                           "t", True, "COMPLETED")
        assert e.schema_version.major == v.SCHEMA_MAJOR
        assert e.schema_fingerprint == v.schema_fingerprint()

    def test_exported_schema_declares_version(self):
        doc = v.schema_document()
        assert doc["schema_version"] == {"major": v.SCHEMA_MAJOR, "minor": v.SCHEMA_MINOR}


# ---------------------------------------------------------------------------
# 2 / 3. Negotiation and rejection before deserialization
# ---------------------------------------------------------------------------

class TestNegotiation:
    def test_missing_version_is_rejected(self):
        raw = payload()
        raw.pop("schema_version")
        with pytest.raises(v.MissingSchemaVersion):
            v.gate(raw)

    def test_malformed_version_is_rejected(self):
        with pytest.raises(v.MissingSchemaVersion):
            v.gate(payload(schema_version={"major": "one"}))

    def test_unsupported_major_is_rejected(self):
        with pytest.raises(v.UnsupportedMajorVersion):
            v.gate(payload(schema_version={"major": 2, "minor": 0}))

    def test_older_major_is_rejected(self):
        with pytest.raises(v.UnsupportedMajorVersion):
            v.gate(payload(schema_version={"major": 0, "minor": 9}))

    def test_exact_version_accepted(self):
        r = v.gate(payload(), model=HubCommand)
        assert r.accepted and not r.newer_minor

    def test_newer_minor_accepted_and_flagged(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 5})
        raw["some_future_field"] = {"anything": True}
        r = v.gate(raw, model=HubCommand)
        assert r.accepted and r.newer_minor
        assert "some_future_field" in r.unknown_fields

    def test_same_minor_with_unknown_field_is_rejected(self):
        """Forward compatibility is a property of newer minors, not a free pass."""
        raw = payload()
        raw["unexpected"] = 1
        with pytest.raises(v.UnsupportedMinorVersion):
            v.gate(raw, model=HubCommand)

    def test_rejection_happens_before_execution_object_exists(self):
        """The gate must reject raw payloads, not constructed commands."""
        raw = payload(schema_version={"major": 99, "minor": 0})
        with pytest.raises(v.UnsupportedMajorVersion):
            v.gate(raw)
        # Nothing was constructed; the caller never got an object to run.
        assert isinstance(raw, dict)


# ---------------------------------------------------------------------------
# 4. Unknown security enum — fail closed
# ---------------------------------------------------------------------------

class TestSecurityEnums:
    def test_unknown_blocked_reason_fails_closed(self):
        raw = payload()
        raw["injected"] = None
        raw.pop("injected")
        raw["mode"] = "single"
        raw["nested"] = {"blocked_reason": "BLOCKED_TOTALLY_FINE_HONEST"}
        raw["schema_version"] = {"major": 1, "minor": v.SCHEMA_MINOR + 1}
        with pytest.raises(v.UnknownSecurityEnum, match="blocked_reason"):
            v.gate(raw)

    def test_unknown_event_type_fails_closed(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["event"] = {"event_type": "SUDDENLY_ALLOWED"}
        with pytest.raises(v.UnknownSecurityEnum, match="event_type"):
            v.gate(raw)

    def test_unknown_approval_class_fails_closed(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["envelope"] = {"approval_class": "NO_RISK_AT_ALL"}
        with pytest.raises(v.UnknownSecurityEnum, match="approval_class"):
            v.gate(raw)

    def test_unknown_mode_fails_closed(self):
        with pytest.raises(v.UnknownSecurityEnum, match="mode"):
            v.gate(payload(mode="autonomous"))

    def test_unknown_terminal_state_fails_closed(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["evidence"] = {"terminal_state": "DEFINITELY_COMPLETED"}
        with pytest.raises(v.UnknownSecurityEnum, match="terminal_state"):
            v.gate(raw)

    def test_newer_minor_cannot_smuggle_unknown_security_enum(self):
        """The whole point of the newer-minor rule."""
        raw = payload(schema_version={"major": 1, "minor": 99})
        raw["x"] = {"approval_class": "FREE_MONEY"}
        with pytest.raises(v.UnknownSecurityEnum):
            v.gate(raw)

    def test_known_security_values_pass(self):
        assert v.gate(payload(mode="parallel", arbitrate="quorum"),
                      model=HubCommand).accepted


# ---------------------------------------------------------------------------
# 5. Unknown informational enum — preserved, no behaviour
# ---------------------------------------------------------------------------

class TestInformationalEnums:
    def test_unknown_stop_reason_is_preserved_not_rejected(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["evidence"] = {"stop_reason": "refusal_v2"}
        result = v.gate(raw)
        assert result.accepted
        assert [u.value for u in result.unknown_informational] == ["refusal_v2"]

    def test_preserved_unknown_grants_no_behaviour(self):
        u = v.UnknownEnumValue(field="evidence.stop_reason", value="refusal_v2")
        assert u.known() is False

    def test_known_informational_value_is_not_flagged(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["evidence"] = {"stop_reason": "end_turn"}
        assert v.gate(raw).unknown_informational == []

    def test_source_reference_kind_is_informational(self):
        raw = payload(schema_version={"major": 1, "minor": v.SCHEMA_MINOR + 1})
        raw["attachments"] = [{"kind": "hologram", "locator": "x"}]
        result = v.gate(raw)
        assert result.accepted
        assert result.unknown_informational[0].value == "hologram"


# ---------------------------------------------------------------------------
# 6. Schema changed after approval
# ---------------------------------------------------------------------------

class TestFingerprintBinding:
    def test_fingerprint_is_stable_across_calls(self):
        assert v.schema_fingerprint() == v.schema_fingerprint()

    def test_schema_change_after_approval_invalidates_it(self, monkeypatch):
        cmd = a_command()
        req = normalize(cmd, cmd.models[0])
        auth = build_authorization(req, disclosure_for(req), 100, 100, 1000)
        monkeypatch.setattr(v, "schema_fingerprint", lambda: "sha256:a-different-contract")
        import hub.approval as approval_mod
        monkeypatch.setattr(approval_mod, "schema_fingerprint",
                            lambda: "sha256:a-different-contract")
        with pytest.raises(v.SchemaFingerprintMismatch):
            auth.verify(req, __import__("hub.approval", fromlist=["x"])
                        .disclosure_hash_for(disclosure_for(req)))

    @pytest.mark.asyncio
    async def test_contract_change_blocks_dispatch(self, monkeypatch):
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")
        monkeypatch.setenv("PF1_ANTHROPIC_MODEL", MODEL)
        cmd = a_command()
        req = normalize(cmd, cmd.models[0])
        cmd.authorizations[f"anthropic:{MODEL}"] = build_authorization(
            req, disclosure_for(req), 12_000, 4_000, 150_000)
        import hub.approval as approval_mod
        monkeypatch.setattr(approval_mod, "schema_fingerprint", lambda: "sha256:changed")
        adapter = AnthropicAdapter(price_book=PRICES)
        events = [e async for e in adapter.stream(cmd, cmd.models[0])]
        assert events[-1].blocked_reason == "BLOCKED_APPROVAL_INVALIDATED"


# ---------------------------------------------------------------------------
# Migrations: declarable, never automatic
# ---------------------------------------------------------------------------

class _V0toV1(v.Migration):
    from_major = 0
    to_major = 1

    def apply(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        payload["migrated"] = True
        return payload


class TestMigrations:
    def test_registered_migration_does_not_rescue_execution_gating(self):
        registry = v.MigrationRegistry()
        registry.register(_V0toV1())
        raw = payload(schema_version={"major": 0, "minor": 1})
        # A migration exists, and the gate still refuses.
        assert registry.get(0, 1) is not None
        with pytest.raises(v.UnsupportedMajorVersion):
            v.gate(raw)

    def test_migration_refuses_to_run_during_live_execution(self):
        registry = v.MigrationRegistry()
        registry.register(_V0toV1())
        with pytest.raises(v.SchemaRejected, match="prohibited"):
            registry.migrate(payload(schema_version={"major": 0, "minor": 1}),
                             during_live_execution=True)

    def test_offline_migration_works_when_called_deliberately(self):
        registry = v.MigrationRegistry()
        registry.register(_V0toV1())
        out = registry.migrate(payload(schema_version={"major": 0, "minor": 1}))
        assert out["migrated"] is True
        assert out["schema_version"]["major"] == v.SUPPORTED_MAJOR

    def test_missing_migration_is_reported(self):
        with pytest.raises(v.UnsupportedMajorVersion):
            v.MigrationRegistry().migrate(payload(schema_version={"major": 0, "minor": 1}))


# ---------------------------------------------------------------------------
# The HTTP boundary must gate too
# ---------------------------------------------------------------------------

@pytest.fixture(scope="module")
def api_client():
    """TestClient over the real app, with no database.

    Deliberately NOT used as a context manager: startup events (and therefore
    `seed()`, which writes to Mongo) only fire when TestClient is entered as
    one. These tests exercise paths that reject before any database access, so
    no Mongo is needed — and if a gate check ever regressed into touching the
    DB first, the test would fail rather than quietly pass.
    """
    import os

    os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
    os.environ.setdefault("DB_NAME", "pf1_versioning_test")
    from fastapi.testclient import TestClient
    import server

    return TestClient(server.app)


class TestHttpGate:
    def test_unversioned_command_is_rejected(self, api_client):
        raw = json.loads(a_command().model_dump_json())
        raw.pop("schema_version")
        r = api_client.post("/api/hub/commands", json=raw)
        assert r.status_code == 422
        assert "MissingSchemaVersion" in r.text

    def test_unsupported_major_is_rejected(self, api_client):
        raw = json.loads(a_command().model_dump_json())
        raw["schema_version"] = {"major": 2, "minor": 0}
        r = api_client.post("/api/hub/commands", json=raw)
        assert r.status_code == 422
        assert "UnsupportedMajorVersion" in r.text

    def test_unknown_security_enum_is_rejected(self, api_client):
        raw = json.loads(a_command().model_dump_json())
        raw["mode"] = "autonomous"
        r = api_client.post("/api/hub/commands", json=raw)
        assert r.status_code == 422
        assert "UnknownSecurityEnum" in r.text

    def test_non_object_body_is_rejected(self, api_client):
        assert api_client.post("/api/hub/commands", json=["nope"]).status_code == 422

    def test_adapters_endpoint_reports_configuration(self, api_client):
        r = api_client.get("/api/hub/adapters")
        assert r.status_code == 200
        by_id = {a["adapter_id"]: a for a in r.json()}
        assert by_id["local.llama"]["enabled"] is True


# ---------------------------------------------------------------------------
# 7. Byte-identical export
# ---------------------------------------------------------------------------

class TestExport:
    def test_export_is_byte_identical(self):
        repo = Path(__file__).resolve().parents[2]
        target = repo / "contracts" / "hub-schema.json"
        before = target.read_text()
        subprocess.run([sys.executable, str(repo / "backend" / "scripts" / "export_hub_schema.py")],
                       check=True, capture_output=True, cwd=str(repo))
        assert target.read_text() == before

    def test_exported_file_matches_runtime_document(self):
        repo = Path(__file__).resolve().parents[2]
        on_disk = json.loads((repo / "contracts" / "hub-schema.json").read_text())
        assert on_disk == json.loads(json.dumps(v.schema_document(), default=str))
