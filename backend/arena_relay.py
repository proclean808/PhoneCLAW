"""
BotCast Arena relay — FastAPI router (Emergent deployment path).

Contract parity with botcast-arena/server/relay.mjs, so the same Arena page
works against either implementation without a code change:

    GET  /api/arena/health -> JSON capability report
    POST /api/arena/chat   -> text/event-stream of arena frames
         data: {"type":"delta","text":"..."}
         data: {"type":"done","usage":{...}|null,"model":"...",
                "finishReason":"stop","upstreamMs":1234}
         data: {"type":"error","code":"ERR_...","message":"..."}

Evidence rules (identical to the Node relay):
  * `usage` is forwarded verbatim from upstream, or null. Never estimated,
    never derived from character counts.
  * `upstreamMs` is this process's measured wall time around the upstream
    request. It is not provider compute time and is labelled as such.
  * Internal tool calls and model-side fan-out are reported as UNAVAILABLE
    because no upstream we speak to exposes them.

Wiring (see botcast-arena/DEPLOY.md):

    ARENA_RELAY_ENABLED=true
    ARENA_UPSTREAM_BASE_URL=https://api.openai.com/v1
    ARENA_UPSTREAM_API_KEY=...            # server-side only

server.py includes this router only when ARENA_RELAY_ENABLED is truthy, so
the control plane's behaviour is unchanged by default.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, List, Literal, Optional

import requests
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

log = logging.getLogger("botcast.arena_relay")

SERVICE = "botcast-arena-relay"
VERSION = "1.0.0"
MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._:/-]{2,120}$")

UPSTREAM_BASE_URL = os.environ.get("ARENA_UPSTREAM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
UPSTREAM_API_KEY = os.environ.get("ARENA_UPSTREAM_API_KEY", "")
UPSTREAM_TIMEOUT_S = float(os.environ.get("ARENA_UPSTREAM_TIMEOUT_S", "180"))
ALLOWED_MODELS = [m.strip() for m in os.environ.get("ARENA_ALLOWED_MODELS", "").split(",") if m.strip()]

router = APIRouter(prefix="/api/arena", tags=["arena"])


class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1, max_length=200_000)


class ChatRequest(BaseModel):
    model: str = Field(min_length=2, max_length=120)
    messages: List[Message] = Field(min_length=1)
    stream: bool = True
    runId: Optional[str] = None
    branchId: Optional[str] = None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _frame(payload: Dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, separators=(',', ':'))}\n\n"


@router.get("/health")
def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "service": SERVICE,
        "version": VERSION,
        "implementation": "fastapi",
        "streaming": True,
        "upstreamConfigured": bool(UPSTREAM_API_KEY),
        "upstreamBaseUrl": UPSTREAM_BASE_URL,
        "models": ALLOWED_MODELS,
        "reports": {
            "usage": "forwarded verbatim from upstream when present, else null",
            "upstreamMs": "relay-measured wall time, not provider compute time",
            "internalToolCalls": "UNAVAILABLE",
            "modelFanOut": "UNAVAILABLE",
        },
        "at": _now(),
    }


@router.post("/chat")
def chat(req: ChatRequest) -> StreamingResponse:
    if not MODEL_ID_RE.match(req.model):
        raise HTTPException(status_code=400, detail="ERR_MODEL_IDENTIFIER_INVALID")

    if ALLOWED_MODELS and req.model not in ALLOWED_MODELS:
        raise HTTPException(status_code=400, detail=f"ERR_MODEL_NOT_ALLOWED: {req.model}")

    if not UPSTREAM_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="ERR_UPSTREAM_KEY_UNCONFIGURED: set ARENA_UPSTREAM_API_KEY on the server. "
                   "The relay never accepts a key from the browser.",
        )

    started = time.time()

    try:
        upstream = requests.post(
            f"{UPSTREAM_BASE_URL}/chat/completions",
            headers={
                "content-type": "application/json",
                "authorization": f"Bearer {UPSTREAM_API_KEY}",
            },
            json={
                "model": req.model,
                "messages": [m.model_dump() for m in req.messages],
                "stream": True,
                "stream_options": {"include_usage": True},
            },
            stream=True,
            timeout=(10, UPSTREAM_TIMEOUT_S),
        )
    except requests.Timeout:
        log.warning("arena upstream timeout model=%s", req.model)
        raise HTTPException(status_code=502, detail="ERR_UPSTREAM_TIMEOUT")
    except requests.RequestException:
        log.warning("arena upstream unreachable model=%s", req.model)
        raise HTTPException(status_code=502, detail="ERR_UPSTREAM_UNREACHABLE")

    if upstream.status_code >= 400:
        detail = upstream.text[:500]
        upstream.close()
        log.warning("arena upstream http error model=%s status=%s", req.model, upstream.status_code)
        raise HTTPException(status_code=502, detail=f"ERR_UPSTREAM_HTTP_{upstream.status_code}: {detail}")

    def stream() -> Iterator[str]:
        usage: Optional[Dict[str, Any]] = None
        provider_model: Optional[str] = None
        finish_reason: Optional[str] = None
        chars = 0

        try:
            for raw in upstream.iter_lines(decode_unicode=True):
                if not raw or not raw.startswith("data:"):
                    continue

                payload = raw[5:].strip()
                if not payload or payload == "[DONE]":
                    continue

                try:
                    event = json.loads(payload)
                except json.JSONDecodeError:
                    continue  # keepalive / non-JSON frame is not evidence

                if event.get("error"):
                    message = event["error"]
                    message = message.get("message") if isinstance(message, dict) else message
                    yield _frame({
                        "type": "error",
                        "code": "ERR_UPSTREAM_STREAM",
                        "message": str(message)[:500],
                    })
                    continue

                if event.get("model"):
                    provider_model = event["model"]
                if event.get("usage"):
                    usage = event["usage"]

                choices = event.get("choices") or []
                choice = choices[0] if choices else {}

                if choice.get("finish_reason"):
                    finish_reason = choice["finish_reason"]

                delta = choice.get("delta") or {}
                text = delta.get("content") or (choice.get("message") or {}).get("content")

                if isinstance(text, str) and text:
                    chars += len(text)
                    yield _frame({"type": "delta", "text": text})

            yield _frame({
                "type": "done",
                "usage": usage,
                "model": provider_model,
                "finishReason": finish_reason,
                "upstreamMs": int((time.time() - started) * 1000),
                "upstreamMsNote": "relay-measured wall time; not provider compute time",
            })

            log.info(
                "arena chat complete model=%s chars=%s upstream_ms=%s usage_reported=%s",
                req.model, chars, int((time.time() - started) * 1000), bool(usage),
            )
        except requests.RequestException as exc:
            yield _frame({
                "type": "error",
                "code": "ERR_UPSTREAM_STREAM",
                "message": str(exc)[:300],
            })
        finally:
            upstream.close()

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"cache-control": "no-cache, no-transform", "x-accel-buffering": "no"},
    )
