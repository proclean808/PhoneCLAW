"""PlatFormula.ONE control-plane API tests.

Tests every seeded endpoint against the public preview URL.
"""
import os
import re
import json
import pytest
import requests
from dotenv import load_dotenv
from pathlib import Path

load_dotenv(Path(__file__).resolve().parents[2] / "frontend" / ".env")
BASE = os.environ["EXPO_PUBLIC_BACKEND_URL"].rstrip("/")
API = f"{BASE}/api"


@pytest.fixture(scope="module")
def s():
    ses = requests.Session()
    ses.headers.update({"Content-Type": "application/json"})
    return ses


# ---------- status / seed ----------
class TestStatus:
    def test_control_plane_status(self, s):
        r = s.get(f"{API}/status/control-plane", timeout=20)
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["ok"] is True
        assert d["mongo_reachable"] is True
        assert d["capabilities"] >= 9
        assert d["rules"] >= 8
        assert d["personas"] >= 3

    def test_no_underscore_id_leak(self, s):
        # Sample several list endpoints for any `_id`
        for path in ["/capabilities", "/policy/rules", "/personas", "/audit"]:
            r = s.get(f"{API}{path}")
            assert r.status_code == 200, path
            body = r.text
            assert '"_id"' not in body, f"MongoDB _id leaked in {path}"


# ---------- capabilities ----------
class TestCapabilities:
    def test_list_capabilities(self, s):
        r = s.get(f"{API}/capabilities")
        assert r.status_code == 200
        caps = r.json()
        ids = {c["id"] for c in caps}
        expected = {"fs.list", "fs.read", "fs.write", "git.status", "service.health",
                    "proc.uptime", "pkg.install", "net.expose", "reasoning.plan"}
        assert expected.issubset(ids), f"missing: {expected - ids}"
        by = {c["id"]: c for c in caps}
        assert by["fs.write"]["requires_approval"] is True
        assert by["pkg.install"]["requires_approval"] is True
        assert by["net.expose"]["requires_approval"] is True
        assert by["fs.list"]["requires_approval"] is False
        assert by["fs.read"]["requires_approval"] is False
        assert by["git.status"]["requires_approval"] is False
        # schema shape
        for c in caps:
            assert "args" in c and "verifications" in c and "tags" in c


# ---------- policy rules ----------
class TestPolicyRules:
    def test_list_rules(self, s):
        r = s.get(f"{API}/policy/rules")
        assert r.status_code == 200
        rules = r.json()
        assert len(rules) >= 8
        by_match = {r["match_capability"]: r["effect"] for r in rules}
        assert by_match["net.expose"] == "deny"
        assert by_match["fs.write"] == "require_approval"
        assert by_match["pkg.install"] == "require_approval"
        assert by_match["fs.*"] == "allow"
        assert by_match["proc.*"] == "allow"
        assert by_match["git.status"] == "allow"
        assert by_match["service.health"] == "allow"
        assert by_match["reasoning.*"] == "allow"


# ---------- plans ----------
class TestPlans:
    def test_plan_from_transcript_fs_list(self, s):
        r = s.post(f"{API}/plans", json={"transcript": "list files in ./workspace"})
        assert r.status_code == 200, r.text
        p = r.json()
        assert p["reasoning_source"] == "rule_based"
        assert p["steps"][0]["capability_id"] == "fs.list"

    def test_plan_unknown_capability_returns_422(self, s):
        r = s.post(f"{API}/plans", json={
            "transcript": "arbitrary",
            "steps": [{"capability_id": "nonexistent.foo", "args": {}}],
        })
        assert r.status_code == 422, r.text

    def test_plan_no_intent_returns_422(self, s):
        r = s.post(f"{API}/plans", json={"transcript": "kajsdhkajsd gibberish 123"})
        assert r.status_code == 422


# ---------- policy evaluate ----------
def _make_plan(s, transcript, steps=None):
    payload = {"transcript": transcript}
    if steps:
        payload["steps"] = steps
    r = s.post(f"{API}/plans", json=payload)
    assert r.status_code == 200, r.text
    return r.json()


class TestPolicyEvaluate:
    def test_allow_fs_list(self, s):
        plan = _make_plan(s, "list files in ./workspace")
        r = s.post(f"{API}/policy/evaluate", json={"plan": plan})
        assert r.status_code == 200
        d = r.json()
        assert d["overall"] == "allow"
        assert d["decisions"][0]["matched_rule_id"]

    def test_deny_net_expose(self, s):
        plan = _make_plan(s, "expose port 8080 to 0.0.0.0",
                          steps=[{"capability_id": "net.expose",
                                  "args": {"port": 8080, "target": "0.0.0.0"}}])
        r = s.post(f"{API}/policy/evaluate", json={"plan": plan})
        assert r.status_code == 200
        d = r.json()
        assert d["overall"] == "deny"
        assert d["decisions"][0]["matched_rule_id"]

    def test_require_approval_fs_write(self, s):
        plan = _make_plan(s, "write file",
                          steps=[{"capability_id": "fs.write",
                                  "args": {"path": "/tmp/x", "content": "hi"}}])
        r = s.post(f"{API}/policy/evaluate", json={"plan": plan})
        assert r.status_code == 200
        d = r.json()
        assert d["overall"] == "require_approval"
        assert d["decisions"][0]["matched_rule_id"]


# ---------- approvals ----------
class TestApprovals:
    def test_approval_lifecycle(self, s):
        plan = _make_plan(s, "write cfg",
                          steps=[{"capability_id": "fs.write",
                                  "args": {"path": "/tmp/y", "content": "z"}}])
        r = s.post(f"{API}/approvals", json={
            "plan_id": plan["id"], "step_index": 0,
            "capability_id": "fs.write",
            "args": {"path": "/tmp/y", "content": "z"},
            "reason": "TEST_ approval",
        })
        assert r.status_code == 200
        ap = r.json()
        aid = ap["id"]
        assert ap["resolution"] is None

        r = s.get(f"{API}/approvals?pending=true")
        assert r.status_code == 200
        assert any(a["id"] == aid for a in r.json())

        r = s.post(f"{API}/approvals/{aid}", json={"resolution": "approved"})
        assert r.status_code == 200
        assert r.json()["resolution"] == "approved"
        assert r.json()["resolved_at"]


# ---------- audit ----------
class TestAudit:
    def test_audit_unreachable_gateway(self, s):
        payload = {
            "kind": "execution",
            "capability_id": "fs.list",
            "args": {"path": "."},
            "verdict": "failed",
            "summary": "TEST_ gateway unreachable",
            "evidence": {
                "exit_code": -1,
                "stdout": "",
                "stderr": "gateway unreachable: connection refused",
                "duration_ms": 12,
                "artifacts": [],
                "verifications": [],
                "gateway_reachable": False,
            },
            "tags": ["TEST_", "gateway_unreachable"],
        }
        r = s.post(f"{API}/audit", json=payload)
        assert r.status_code == 200, r.text
        rec = r.json()
        rid = rec["id"]
        assert rec["verdict"] == "failed"
        assert rec["evidence"]["gateway_reachable"] is False
        assert "gateway unreachable" in rec["evidence"]["stderr"]

        r = s.get(f"{API}/audit?limit=5")
        assert r.status_code == 200
        rows = r.json()
        # newest-first
        assert rows[0]["id"] == rid

        r = s.get(f"{API}/audit/{rid}")
        assert r.status_code == 200
        assert r.json()["id"] == rid


# ---------- personas ----------
class TestPersonas:
    def test_personas_seed(self, s):
        r = s.get(f"{API}/personas")
        assert r.status_code == 200
        ps = r.json()
        labels = {p["label"] for p in ps}
        assert {"Owner", "Known contact", "Unknown"}.issubset(labels)
        assert len(ps) >= 3
