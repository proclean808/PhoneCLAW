"""Akasha voice-session broker.

The Akasha studio (apps/akasha/index.html) opens a WebSocket straight to
xAI's realtime endpoint from the browser. That handshake needs a credential,
and a browser is not a place to keep one: anything shipped to the page is
readable by anyone who loads the page.

So the permanent `XAI_API_KEY` stays here, server-side, and this endpoint
exchanges it for a short-lived ephemeral client secret scoped to a single
realtime session. Only that secret crosses to the browser.

Upstream contract (xAI):
    POST https://api.x.ai/v1/realtime/client_secrets
    Authorization: Bearer <XAI_API_KEY>
    {"expires_after": {"seconds": 300}}
  ->  {"value": "<ephemeral secret>", "expires_at": <unix seconds>}

The client then opens
    wss://api.x.ai/v1/realtime?model=grok-voice-latest
with the WebSocket subprotocol `xai-client-secret.<value>`.

Nothing here fabricates a token. If `XAI_API_KEY` is unset, or xAI refuses,
the caller gets an honest error rather than a stub the browser would fail on
later with a confusing close code.
"""

from __future__ import annotations

from collections import deque
from typing import Any, Deque, Dict, Optional, Tuple
import logging
import os
import time

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

log = logging.getLogger("platformula.voice_broker")

# --- upstream ---------------------------------------------------------------

XAI_CLIENT_SECRETS_URL = os.environ.get(
    "XAI_CLIENT_SECRETS_URL", "https://api.x.ai/v1/realtime/client_secrets"
)
UPSTREAM_TIMEOUT_S = float(os.environ.get("XAI_BROKER_TIMEOUT_S", "15"))

# --- policy -----------------------------------------------------------------
# A realtime session only needs the secret long enough to complete one WS
# handshake. Short TTLs keep the blast radius of a leaked secret small, so a
# caller may ask for less but never for more.
MIN_TTL_S = 60
MAX_TTL_S = 600
DEFAULT_TTL_S = 300

# Per-IP mint ceiling. Each mint costs an upstream call against the shared
# API key, so an open endpoint is an open tab on someone else's bill. The
# studio's own error copy already tells the user what a 429 means.
RATE_LIMIT_MINTS = int(os.environ.get("XAI_BROKER_RATE_LIMIT", "12"))
RATE_LIMIT_WINDOW_S = float(os.environ.get("XAI_BROKER_RATE_WINDOW_S", "60"))

_mints: Dict[str, Deque[float]] = {}


def _client_ip(request: Request) -> str:
    """Best-effort caller identity for rate limiting.

    Behind the preview ingress the peer address is the proxy, so prefer the
    first hop in X-Forwarded-For. This buckets requests; it is not an
    authentication signal and is not treated as one.
    """
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:
        first = fwd.split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


def _rate_limited(key: str, now: Optional[float] = None) -> bool:
    """Record a mint for `key`; True when it exceeds the window's allowance."""
    now = time.monotonic() if now is None else now
    window = _mints.setdefault(key, deque())
    cutoff = now - RATE_LIMIT_WINDOW_S
    while window and window[0] <= cutoff:
        window.popleft()
    if len(window) >= RATE_LIMIT_MINTS:
        return True
    window.append(now)
    # Keep the table from growing without bound on a long-lived process.
    if len(_mints) > 4096:
        for stale in [k for k, v in _mints.items() if not v or v[-1] <= cutoff]:
            _mints.pop(stale, None)
    return False


def _reset_rate_limits() -> None:
    """Test hook — drop all recorded mints."""
    _mints.clear()


# --- models -----------------------------------------------------------------

class ExpiresAfter(BaseModel):
    seconds: int = DEFAULT_TTL_S


class VoiceSessionRequest(BaseModel):
    expires_after: ExpiresAfter = Field(default_factory=ExpiresAfter)


class VoiceSessionResponse(BaseModel):
    """Exactly what the browser needs, and nothing else.

    Deliberately not a passthrough of the upstream body: whatever xAI adds to
    that payload later should not reach the page without someone deciding it
    should.
    """
    value: str
    expires_at: Optional[int] = None


def _clamp_ttl(seconds: Any) -> int:
    try:
        requested = int(seconds)
    except (TypeError, ValueError):
        return DEFAULT_TTL_S
    return max(MIN_TTL_S, min(MAX_TTL_S, requested))


def _extract_secret(payload: Dict[str, Any]) -> Tuple[Optional[str], Optional[int]]:
    """Pull (value, expires_at) out of an xAI client-secret response.

    The documented shape is a flat {"value", "expires_at"}. The nested
    {"client_secret": {...}} form is accepted too, because sibling realtime
    APIs use it and an extra branch is cheaper than a broken Connect button.
    """
    secret = payload.get("client_secret")
    if isinstance(secret, dict):
        inner_value = secret.get("value")
        inner_exp = secret.get("expires_at", payload.get("expires_at"))
        if isinstance(inner_value, str) and inner_value:
            exp = inner_exp if isinstance(inner_exp, int) else None
            return inner_value, exp
    if isinstance(secret, str) and secret:
        exp = payload.get("expires_at")
        return secret, exp if isinstance(exp, int) else None
    for key in ("value", "token", "secret"):
        candidate = payload.get(key)
        if isinstance(candidate, str) and candidate:
            exp = payload.get("expires_at")
            return candidate, exp if isinstance(exp, int) else None
    return None, None


# --- route ------------------------------------------------------------------

router = APIRouter()


@router.post("/voice-session", response_model=VoiceSessionResponse)
async def create_voice_session(req: VoiceSessionRequest, request: Request):
    """Mint a short-lived xAI realtime client secret for the Akasha studio."""
    api_key = os.environ.get("XAI_API_KEY", "").strip()
    if not api_key:
        # 503, not 500: the service is fine, it simply has not been given a
        # key yet. The studio surfaces the message verbatim.
        raise HTTPException(
            503,
            "Voice is not configured on this server. Set XAI_API_KEY in backend/.env.",
        )

    if _rate_limited(_client_ip(request)):
        raise HTTPException(429, "Too many voice sessions. Try again in a minute.")

    ttl = _clamp_ttl(req.expires_after.seconds)

    try:
        async with httpx.AsyncClient(timeout=UPSTREAM_TIMEOUT_S) as h:
            r = await h.post(
                XAI_CLIENT_SECRETS_URL,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={"expires_after": {"seconds": ttl}},
            )
    except Exception as e:  # network down, DNS, TLS, timeout
        log.warning("voice-session upstream unreachable: %s: %s", type(e).__name__, e)
        raise HTTPException(502, f"Could not reach xAI: {type(e).__name__}")

    if r.status_code >= 400:
        # Upstream error text can echo request details, so it is logged
        # server-side and summarized to the caller by status alone.
        log.warning("voice-session upstream %s: %s", r.status_code, r.text[:500])
        if r.status_code in (401, 403):
            raise HTTPException(502, "xAI rejected the server API key.")
        if r.status_code == 429:
            raise HTTPException(429, "xAI rate limit reached. Try again in a minute.")
        raise HTTPException(502, f"xAI returned {r.status_code}.")

    try:
        payload = r.json()
    except ValueError:
        log.warning("voice-session upstream sent non-JSON body")
        raise HTTPException(502, "xAI returned a non-JSON response.")

    if not isinstance(payload, dict):
        raise HTTPException(502, "xAI returned an unexpected response shape.")

    value, expires_at = _extract_secret(payload)
    if not value:
        log.warning("voice-session upstream response had no secret; keys=%s",
                    sorted(payload.keys()))
        raise HTTPException(502, "xAI response contained no client secret.")

    if expires_at is None:
        expires_at = int(time.time()) + ttl

    return VoiceSessionResponse(value=value, expires_at=expires_at)


class VoiceConfigStatus(BaseModel):
    """Whether voice can work, without revealing anything about the key."""
    configured: bool
    upstream: str
    min_ttl_s: int
    max_ttl_s: int
    default_ttl_s: int
    rate_limit_per_window: int
    rate_limit_window_s: float


@router.get("/voice-session/status", response_model=VoiceConfigStatus)
async def voice_session_status():
    return VoiceConfigStatus(
        configured=bool(os.environ.get("XAI_API_KEY", "").strip()),
        upstream=XAI_CLIENT_SECRETS_URL,
        min_ttl_s=MIN_TTL_S,
        max_ttl_s=MAX_TTL_S,
        default_ttl_s=DEFAULT_TTL_S,
        rate_limit_per_window=RATE_LIMIT_MINTS,
        rate_limit_window_s=RATE_LIMIT_WINDOW_S,
    )
