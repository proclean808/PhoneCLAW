"""Akasha voice-session broker tests.

These run entirely in-process against a stubbed xAI upstream — no Mongo, no
preview URL, no real API key, no network. What they pin down is the contract
the browser depends on: a real secret when xAI gives one, an honest error
when it does not, and the permanent key never appearing in a response.
"""
import importlib
import json
import sys
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_broker  # noqa: E402

REAL_KEY = "xai-permanent-key-must-never-leak"
EPHEMERAL = "xai-ephemeral-abc123"


@pytest.fixture
def app_client(monkeypatch):
    """A minimal app carrying only the broker router, under /api."""
    monkeypatch.setenv("XAI_API_KEY", REAL_KEY)
    voice_broker._reset_rate_limits()
    app = FastAPI()
    app.include_router(voice_broker.router, prefix="/api")
    with TestClient(app) as c:
        yield c


def stub_upstream(monkeypatch, *, status=200, body=None, raw=None, capture=None,
                  raises=None):
    """Replace httpx.AsyncClient.post with a canned xAI response."""
    async def _post(self, url, headers=None, json=None, **kw):
        if capture is not None:
            capture["url"] = url
            capture["headers"] = headers or {}
            capture["json"] = json
        if raises is not None:
            raise raises
        content = raw if raw is not None else (
            __import__("json").dumps(body if body is not None else {}).encode()
        )
        return httpx.Response(
            status, content=content,
            headers={"content-type": "application/json"},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", _post)


# ---------- happy path ----------

class TestMint:
    def test_returns_ephemeral_secret(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"value": EPHEMERAL, "expires_at": 1893456000})
        r = app_client.post("/api/voice-session", json={"expires_after": {"seconds": 300}})
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["value"] == EPHEMERAL
        assert d["expires_at"] == 1893456000

    def test_permanent_key_never_reaches_the_client(self, app_client, monkeypatch):
        # Even if the upstream were to echo the key back, it must not survive
        # into the response the browser sees.
        stub_upstream(monkeypatch, body={"value": EPHEMERAL, "api_key": REAL_KEY,
                                         "echo": {"authorization": f"Bearer {REAL_KEY}"}})
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 200, r.text
        assert REAL_KEY not in r.text
        assert set(r.json()) == {"value", "expires_at"}

    def test_key_is_sent_upstream_as_bearer(self, app_client, monkeypatch):
        cap = {}
        stub_upstream(monkeypatch, body={"value": EPHEMERAL}, capture=cap)
        app_client.post("/api/voice-session", json={})
        assert cap["headers"]["Authorization"] == f"Bearer {REAL_KEY}"
        assert cap["url"] == voice_broker.XAI_CLIENT_SECRETS_URL

    def test_missing_expires_at_is_filled_in(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"value": EPHEMERAL})
        d = app_client.post("/api/voice-session", json={}).json()
        assert isinstance(d["expires_at"], int) and d["expires_at"] > 0

    def test_nested_client_secret_shape_is_accepted(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"client_secret": {"value": EPHEMERAL,
                                                           "expires_at": 1893456000}})
        d = app_client.post("/api/voice-session", json={}).json()
        assert d["value"] == EPHEMERAL and d["expires_at"] == 1893456000

    def test_string_client_secret_shape_is_accepted(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"client_secret": EPHEMERAL, "expires_at": 42})
        d = app_client.post("/api/voice-session", json={}).json()
        assert d["value"] == EPHEMERAL and d["expires_at"] == 42


# ---------- TTL policy ----------

class TestTTL:
    @pytest.mark.parametrize("asked,sent", [
        (300, 300), (60, 60), (600, 600),
        (5, voice_broker.MIN_TTL_S),        # too short -> floor
        (86400, voice_broker.MAX_TTL_S),    # too long  -> ceiling
        (-1, voice_broker.MIN_TTL_S),
    ])
    def test_ttl_is_clamped(self, app_client, monkeypatch, asked, sent):
        cap = {}
        stub_upstream(monkeypatch, body={"value": EPHEMERAL}, capture=cap)
        app_client.post("/api/voice-session", json={"expires_after": {"seconds": asked}})
        assert cap["json"]["expires_after"]["seconds"] == sent

    def test_empty_body_uses_default_ttl(self, app_client, monkeypatch):
        cap = {}
        stub_upstream(monkeypatch, body={"value": EPHEMERAL}, capture=cap)
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 200
        assert cap["json"]["expires_after"]["seconds"] == voice_broker.DEFAULT_TTL_S


# ---------- failure modes: honest, never a fabricated token ----------

class TestFailures:
    def test_unconfigured_server_says_so(self, monkeypatch):
        monkeypatch.delenv("XAI_API_KEY", raising=False)
        voice_broker._reset_rate_limits()
        app = FastAPI()
        app.include_router(voice_broker.router, prefix="/api")
        with TestClient(app) as c:
            r = c.post("/api/voice-session", json={})
        assert r.status_code == 503
        assert "XAI_API_KEY" in r.json()["detail"]

    def test_blank_key_is_treated_as_unconfigured(self, monkeypatch):
        monkeypatch.setenv("XAI_API_KEY", "   ")
        voice_broker._reset_rate_limits()
        app = FastAPI()
        app.include_router(voice_broker.router, prefix="/api")
        with TestClient(app) as c:
            r = c.post("/api/voice-session", json={})
        assert r.status_code == 503

    def test_upstream_auth_failure_is_502_not_401(self, app_client, monkeypatch):
        # A bad *server* key is not the browser's fault; surfacing 401 would
        # make the studio tell the user their request was refused.
        stub_upstream(monkeypatch, status=401, body={"error": "invalid api key"})
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 502
        assert "server API key" in r.json()["detail"]

    def test_upstream_rate_limit_passes_through_as_429(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, status=429, body={"error": "slow down"})
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 429

    def test_upstream_5xx_becomes_502(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, status=500, body={"error": "boom"})
        assert app_client.post("/api/voice-session", json={}).status_code == 502

    def test_network_error_becomes_502(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, raises=httpx.ConnectError("dns"))
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 502
        assert "Could not reach xAI" in r.json()["detail"]

    def test_non_json_upstream_becomes_502(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, raw=b"<html>gateway</html>")
        assert app_client.post("/api/voice-session", json={}).status_code == 502

    def test_tokenless_upstream_body_becomes_502(self, app_client, monkeypatch):
        # Never invent a token to make the page's Connect button look happy.
        stub_upstream(monkeypatch, body={"ok": True})
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 502
        assert "no client secret" in r.json()["detail"]

    def test_upstream_error_text_is_not_echoed(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, status=400,
                      body={"error": f"key {REAL_KEY} is malformed"})
        r = app_client.post("/api/voice-session", json={})
        assert r.status_code == 502
        assert REAL_KEY not in r.text


# ---------- rate limiting ----------

class TestRateLimit:
    def test_burst_is_capped_per_caller(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"value": EPHEMERAL})
        codes = [app_client.post("/api/voice-session", json={},
                                 headers={"x-forwarded-for": "203.0.113.7"}).status_code
                 for _ in range(voice_broker.RATE_LIMIT_MINTS + 3)]
        assert codes[:voice_broker.RATE_LIMIT_MINTS] == [200] * voice_broker.RATE_LIMIT_MINTS
        assert codes[voice_broker.RATE_LIMIT_MINTS:] == [429, 429, 429]

    def test_limit_is_per_ip(self, app_client, monkeypatch):
        stub_upstream(monkeypatch, body={"value": EPHEMERAL})
        for _ in range(voice_broker.RATE_LIMIT_MINTS):
            app_client.post("/api/voice-session", json={},
                            headers={"x-forwarded-for": "203.0.113.7"})
        blocked = app_client.post("/api/voice-session", json={},
                                  headers={"x-forwarded-for": "203.0.113.7"})
        other = app_client.post("/api/voice-session", json={},
                                headers={"x-forwarded-for": "198.51.100.4"})
        assert blocked.status_code == 429
        assert other.status_code == 200

    def test_window_slides(self):
        voice_broker._reset_rate_limits()
        t = 1000.0
        for i in range(voice_broker.RATE_LIMIT_MINTS):
            assert voice_broker._rate_limited("ip", now=t + i * 0.001) is False
        assert voice_broker._rate_limited("ip", now=t + 1) is True
        # Past the window, the allowance is back.
        assert voice_broker._rate_limited(
            "ip", now=t + voice_broker.RATE_LIMIT_WINDOW_S + 1) is False


# ---------- status ----------

class TestStatus:
    def test_status_reports_configured_without_leaking(self, app_client):
        r = app_client.get("/api/voice-session/status")
        assert r.status_code == 200
        d = r.json()
        assert d["configured"] is True
        assert d["default_ttl_s"] == voice_broker.DEFAULT_TTL_S
        assert REAL_KEY not in r.text

    def test_status_reports_unconfigured(self, monkeypatch):
        monkeypatch.delenv("XAI_API_KEY", raising=False)
        app = FastAPI()
        app.include_router(voice_broker.router, prefix="/api")
        with TestClient(app) as c:
            assert c.get("/api/voice-session/status").json()["configured"] is False


# ---------- the shipped page ----------

class TestStudioPage:
    PAGE = Path(__file__).resolve().parents[2] / "apps" / "akasha" / "index.html"

    def test_page_exists(self):
        assert self.PAGE.is_file()

    def test_page_calls_the_broker_endpoint(self):
        html = self.PAGE.read_text(encoding="utf-8")
        assert "SESSION_ENDPOINT='/api/voice-session'" in html

    def test_page_carries_no_api_key(self):
        html = self.PAGE.read_text(encoding="utf-8")
        assert "xai-" not in html.replace("xai-client-secret", "")
