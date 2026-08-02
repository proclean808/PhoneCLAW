"""PlatFormula.ONE V1 iter-2: REAL round-trip tests.

Covers:
- /api/gateway/* proxy → local Termux gateway (real subprocess execution)
- /api/llama/*   proxy → local llama.cpp server (real inference)
- Audit accepts new evidence fields (gateway_url, request_payload with
  redacted auth_token, response_payload) and returns them on GET.
- Multi-step planner: /api/plans with explicit steps.
- Persona editor CRUD.
"""
import os
import time
import uuid
import pytest
import requests
from dotenv import load_dotenv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / "frontend" / ".env")
BASE = os.environ["EXPO_PUBLIC_BACKEND_URL"].rstrip("/")
API = f"{BASE}/api"


def _control_token() -> str:
    """The owner token the running control plane expects.

    Generated on first boot and persisted, so tests read it the same way the
    owner does rather than hardcoding a secret.
    """
    import os as _os
    from pathlib import Path as _Path
    env = _os.environ.get("PF1_CONTROL_TOKEN", "").strip()
    if env:
        return env
    f = _Path(__file__).resolve().parents[1] / "data" / "control.token"
    return f.read_text().strip() if f.is_file() else ""


CONTROL_TOKEN = _control_token()
AUTH = {"Authorization": f"Bearer {CONTROL_TOKEN}"} if CONTROL_TOKEN else {}



def _gateway_token() -> str:
    """Resolve the token the running gateway actually accepts.

    scripts/dev-up.sh generates a token per machine and writes it to
    .run/gateway.token, so a hardcoded constant here only works by accident.
    Explicit env wins, then whatever the launcher wrote, then the documented
    reference value for a hand-started gateway.
    """
    from_env = os.environ.get("PF1_GATEWAY_TOKEN", "").strip()
    if from_env:
        return from_env
    token_file = ROOT / ".run" / "gateway.token"
    if token_file.is_file():
        stored = token_file.read_text().strip()
        if stored:
            return stored
    return "pf1-reference-token-abc123"


TOKEN = _gateway_token()


@pytest.fixture(scope="module")
def s():
    ses = requests.Session()
    ses.headers.update({"Content-Type": "application/json", **AUTH})
    return ses


def _nonce():
    return f"t-{uuid.uuid4().hex}"


# ---------- Gateway proxy round-trip ----------
class TestGatewayRoundTrip:
    def test_gateway_health_proxy(self, s):
        r = s.get(f"{API}/gateway/health", timeout=15)
        assert r.status_code == 200, r.text
        d = r.json()
        assert d.get("ok") is True
        assert "proc.uptime" in d.get("allowlist", [])
        # net.expose must NOT be allowlisted (per problem statement)
        assert "net.expose" not in d.get("allowlist", []), \
            f"net.expose should not be allowlisted, got: {d.get('allowlist')}"

    def test_gateway_real_uptime(self, s):
        payload = {
            "capability_id": "proc.uptime",
            "args": {},
            "nonce": _nonce(),
            "verifications": [
                {"kind": "exit_code_zero", "args": {}},
                {"kind": "stdout_regex", "args": {"pattern": "load average"}},
            ],
        }
        r = s.post(f"{API}/gateway/exec",
                   headers={"Authorization": f"Bearer {TOKEN}",
                            "Content-Type": "application/json"},
                   json=payload, timeout=30)
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["exit_code"] == 0, f"expected exit_code=0, got {d}"
        assert "load average" in d["stdout"], f"stdout missing 'load average': {d['stdout']!r}"
        assert d["ok"] is True
        # both verifications must be present and passed=true
        vmap = {v["kind"]: v for v in d.get("verifications", [])}
        assert vmap["exit_code_zero"]["passed"] is True
        assert vmap["stdout_regex"]["passed"] is True

    def test_gateway_auth_missing_returns_401(self, s):
        payload = {"capability_id": "proc.uptime", "args": {}, "nonce": _nonce(),
                   "verifications": []}
        r = s.post(f"{API}/gateway/exec",
                   headers={"Content-Type": "application/json"},
                   json=payload, timeout=15)
        assert r.status_code == 401, f"expected 401, got {r.status_code}: {r.text}"

    def test_gateway_allowlist_rejects_net_expose(self, s):
        payload = {
            "capability_id": "net.expose",
            "args": {"port": 9999, "target": "0.0.0.0"},
            "nonce": _nonce(),
            "verifications": [],
        }
        r = s.post(f"{API}/gateway/exec",
                   headers={"Authorization": f"Bearer {TOKEN}",
                            "Content-Type": "application/json"},
                   json=payload, timeout=15)
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["ok"] is False
        assert d["exit_code"] == -403, f"expected -403, got {d['exit_code']}"
        kinds = {v["kind"]: v for v in d.get("verifications", [])}
        assert "gateway.allowlist" in kinds
        assert kinds["gateway.allowlist"]["passed"] is False

    def test_gateway_nonce_replay(self, s):
        n = _nonce()
        payload = {"capability_id": "proc.uptime", "args": {}, "nonce": n,
                   "verifications": [{"kind": "exit_code_zero", "args": {}}]}
        hdrs = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"}
        r1 = s.post(f"{API}/gateway/exec", headers=hdrs, json=payload, timeout=15)
        assert r1.status_code == 200
        assert r1.json()["exit_code"] == 0
        r2 = s.post(f"{API}/gateway/exec", headers=hdrs, json=payload, timeout=15)
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["exit_code"] == -409, f"expected -409 on replay, got {d2}"


# ---------- Llama proxy round-trip ----------
class TestLlamaRoundTrip:
    """Exercises the local-reasoning tier.

    The llama server is an *optional* on-device component: the assistant runs
    on the rule-based planner without it, and the model weights are not in
    this repo. So when nothing is listening we skip with the reason rather
    than fail — but when a server IS up, every assertion below is enforced.
    """

    def test_llama_chat_completion(self, s):
        payload = {
            "messages": [{"role": "user", "content": "Reply with just 'hello'."}],
            "max_tokens": 20,
            "temperature": 0.1,
        }
        t0 = time.time()
        r = s.post(f"{API}/llama/v1/chat/completions",
                   headers={"Content-Type": "application/json"},
                   json=payload, timeout=30)
        elapsed = time.time() - t0
        if r.status_code == 502 and "proxy_error" in r.text:
            pytest.skip(
                "No llama server on PF1_LLAMA_LOCAL — start one with "
                "scripts/run-llama-server.sh and a GGUF model to exercise this path."
            )
        assert r.status_code == 200, r.text
        assert elapsed < 30.0, f"llama took too long: {elapsed:.2f}s"
        d = r.json()
        assert d["object"] == "chat.completion"
        assert d.get("model"), f"missing model field: {d}"
        assert d["choices"][0]["message"]["content"], "empty content"
        assert d["usage"]["completion_tokens"] > 0


# ---------- Audit with new evidence fields ----------
class TestAuditEvidenceFields:
    def test_audit_accepts_wire_payloads(self, s):
        redacted = f"redacted:sha256:{'a' * 12}"
        payload = {
            "kind": "execution",
            "capability_id": "proc.uptime",
            "args": {},
            "verdict": "success",
            "summary": "TEST_ round-trip evidence",
            "evidence": {
                "exit_code": 0,
                "stdout": "10:12:00 up 3 days, load average: 0.1, 0.2, 0.3",
                "stderr": "",
                "duration_ms": 55,
                "artifacts": [],
                "verifications": [
                    {"kind": "exit_code_zero", "passed": True, "detail": "exit_code=0"},
                ],
                "gateway_reachable": True,
                "gateway_url": "https://example/api/gateway/exec",
                "request_payload": {
                    "capability_id": "proc.uptime",
                    "args": {},
                    "auth_token": redacted,
                    "nonce": "t-abc",
                },
                "response_payload": {"ok": True, "exit_code": 0},
            },
            "tags": ["TEST_", "roundtrip"],
        }
        r = s.post(f"{API}/audit", json=payload)
        assert r.status_code == 200, r.text
        rid = r.json()["id"]
        g = s.get(f"{API}/audit/{rid}")
        assert g.status_code == 200
        rec = g.json()
        ev = rec["evidence"]
        assert ev["gateway_url"] == "https://example/api/gateway/exec"
        assert ev["request_payload"]["auth_token"] == redacted
        assert ev["request_payload"]["auth_token"].startswith("redacted:")
        assert ev["response_payload"]["ok"] is True


# ---------- Multi-step planner ----------
class TestMultiStepPlanner:
    def test_two_step_plan_and_evaluate(self, s):
        r = s.post(f"{API}/plans", json={
            "transcript": "check uptime then list workspace",
            "steps": [
                {"capability_id": "proc.uptime", "args": {}},
                {"capability_id": "fs.list", "args": {"path": "/root/workspace"}},
            ],
        })
        assert r.status_code == 200, r.text
        plan = r.json()
        assert len(plan["steps"]) == 2
        assert plan["steps"][0]["capability_id"] == "proc.uptime"
        assert plan["steps"][1]["capability_id"] == "fs.list"

        r = s.post(f"{API}/policy/evaluate", json={"plan": plan})
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["overall"] == "allow"
        assert len(d["decisions"]) == 2
        assert all(dec["effect"] == "allow" for dec in d["decisions"])


# ---------- Persona CRUD ----------
class TestPersonaCRUD:
    def test_persona_full_lifecycle(self, s):
        # Baseline: default 3 personas must still be present.
        r = s.get(f"{API}/personas")
        assert r.status_code == 200
        before = r.json()
        default_labels = {"Owner", "Known contact", "Unknown"}
        assert default_labels.issubset({p["label"] for p in before})

        # Create
        create = s.post(f"{API}/personas", json={
            "label": "TEST_persona",
            "number_pattern": r"^\+12345$",
            "greeting": "hi",
            "auto_answer": False,
            "can_execute": False,
        })
        assert create.status_code == 200, create.text
        p = create.json()
        pid = p["id"]
        assert p["label"] == "TEST_persona"

        # Update
        upd = s.patch(f"{API}/personas/{pid}", json={
            "label": "TEST_persona_v2",
            "greeting": "hello there",
            "auto_answer": True,
            "can_execute": True,
        })
        assert upd.status_code == 200, upd.text
        u = upd.json()
        assert u["label"] == "TEST_persona_v2"
        assert u["greeting"] == "hello there"
        assert u["auto_answer"] is True
        assert u["can_execute"] is True

        # Verify persistence via list
        listed = s.get(f"{API}/personas").json()
        assert any(x["id"] == pid and x["label"] == "TEST_persona_v2" for x in listed)

        # Delete
        d = s.delete(f"{API}/personas/{pid}")
        assert d.status_code == 200, d.text
        # Subsequent list must not include it; PATCH must 404
        listed2 = s.get(f"{API}/personas").json()
        assert not any(x["id"] == pid for x in listed2)
        upd404 = s.patch(f"{API}/personas/{pid}", json={"label": "x"})
        assert upd404.status_code == 404

        # Defaults still present
        after = s.get(f"{API}/personas").json()
        assert default_labels.issubset({p["label"] for p in after})
