"""Anthropic Messages adapter (Phase 1B item 1).

The only production remote adapter. Two halves, split so the protocol half is
testable without a network:

* `AnthropicStreamDecoder` — pure state machine over SSE frames. Recorded
  fixtures drive it directly in tests.
* `AnthropicAdapter` — httpx transport, timeouts, cancellation, evidence.

Semantic completion is not HTTP success. A 200 whose stream ends without
`message_stop` is a ProtocolError, and whatever text arrived is preserved and
marked incomplete rather than returned as an answer.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Dict, List, Optional

from .errors import ProtocolError, ProviderRejected, ProviderTimeout, TransportError
from .sse import SSEFrame, SSEParser

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2023-06-01"
DEFAULT_MODEL_ENV = "PF1_ANTHROPIC_MODEL"


@dataclass
class DecodedEvent:
    """One semantic event lifted out of the wire protocol."""

    kind: str                      # "text" | "usage" | "stop" | "ping"
    text: str = ""
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    stop_reason: Optional[str] = None


@dataclass
class AnthropicStreamDecoder:
    """Turns SSE frames into DecodedEvents, enforcing protocol invariants.

    Rejects: a second `message_start` (duplicate provider event), a
    `content_block_delta` before any `message_start`, unparseable JSON, and a
    stream that ends without `message_stop`.
    """

    started: bool = False
    stopped: bool = False
    text: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    stop_reason: Optional[str] = None
    _seen_stop: bool = field(default=False, repr=False)

    def feed_frame(self, frame: SSEFrame) -> List[DecodedEvent]:
        if not frame.data:
            return []
        if frame.data.strip() == "[DONE]":
            return []
        try:
            payload = json.loads(frame.data)
        except json.JSONDecodeError as e:
            raise ProtocolError(f"unparseable SSE data frame: {e}") from e
        if not isinstance(payload, dict):
            raise ProtocolError("SSE data frame was not a JSON object")

        etype = payload.get("type") or frame.event
        if etype == "error":
            err = payload.get("error") or {}
            raise ProviderRejected(
                f"provider error {err.get('type', 'unknown')}: {err.get('message', '')}"
            )
        if etype == "ping":
            return [DecodedEvent(kind="ping")]

        if etype == "message_start":
            if self.started:
                raise ProtocolError("duplicate message_start in one stream")
            self.started = True
            usage = ((payload.get("message") or {}).get("usage")) or {}
            self.input_tokens = int(usage.get("input_tokens") or 0)
            self.output_tokens = int(usage.get("output_tokens") or 0)
            return [DecodedEvent(kind="usage", input_tokens=self.input_tokens,
                                 output_tokens=self.output_tokens)]

        if etype in ("content_block_start", "content_block_stop", "message_delta_start"):
            if not self.started:
                raise ProtocolError(f"{etype} arrived before message_start")
            if etype == "content_block_start":
                block = payload.get("content_block") or {}
                seed = block.get("text") or ""
                if seed:
                    self.text += seed
                    return [DecodedEvent(kind="text", text=seed)]
            return []

        if etype == "content_block_delta":
            if not self.started:
                raise ProtocolError("content_block_delta arrived before message_start")
            delta = payload.get("delta") or {}
            if delta.get("type") == "text_delta":
                piece = delta.get("text") or ""
                self.text += piece
                return [DecodedEvent(kind="text", text=piece)]
            return []

        if etype == "message_delta":
            usage = payload.get("usage") or {}
            out = usage.get("output_tokens")
            if out is not None:
                self.output_tokens = int(out)
            self.stop_reason = (payload.get("delta") or {}).get("stop_reason") or self.stop_reason
            return [DecodedEvent(kind="usage", output_tokens=self.output_tokens,
                                 stop_reason=self.stop_reason)]

        if etype == "message_stop":
            if not self.started:
                raise ProtocolError("message_stop arrived before message_start")
            self._seen_stop = True
            self.stopped = True
            return [DecodedEvent(kind="stop", stop_reason=self.stop_reason,
                                 input_tokens=self.input_tokens,
                                 output_tokens=self.output_tokens)]

        # Unknown event types are ignored forward-compatibly, per SSE practice.
        return []

    def assert_complete(self) -> None:
        """Raise unless the stream reached a real semantic end."""
        if not self.started:
            raise ProtocolError("stream ended before message_start — no content received")
        if not self._seen_stop:
            raise ProtocolError(
                "stream ended without message_stop — partial output is incomplete"
            )


def build_request_body(request, stream: bool = True) -> Dict[str, Any]:
    """Map a NormalizedRequest onto the Anthropic wire body."""
    body: Dict[str, Any] = {
        "model": request.model_id,
        "max_tokens": request.max_output_tokens,
        "messages": [{"role": m.role, "content": m.content} for m in request.messages],
        "stream": stream,
    }
    if request.system:
        body["system"] = request.system
    if request.temperature is not None:
        body["temperature"] = request.temperature
    if request.stop_sequences:
        body["stop_sequences"] = list(request.stop_sequences)
    return body


def redacted_headers(api_key_present: bool) -> Dict[str, str]:
    """Headers as they may be recorded. The key is never among them."""
    return {
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
        "x-api-key": "redacted" if api_key_present else "absent",
    }


def _auth_headers(api_key: str) -> Dict[str, str]:
    return {
        "x-api-key": api_key,
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
        "accept": "text/event-stream",
    }


async def stream_messages(
    request,
    api_key: str,
    idle_timeout_s: float = 30.0,
    connect_timeout_s: float = 10.0,
    url: str = API_URL,
    client_factory=None,
) -> AsyncIterator[DecodedEvent]:
    """Stream one Anthropic completion.

    Cancellation propagates: `httpx`'s streaming context closes the underlying
    connection when this generator is closed or the surrounding task is
    cancelled, so the provider connection does not outlive the run.
    """
    import httpx

    decoder = AnthropicStreamDecoder()
    parser = SSEParser()
    body = build_request_body(request)
    timeout = httpx.Timeout(connect=connect_timeout_s, read=idle_timeout_s,
                            write=connect_timeout_s, pool=connect_timeout_s)
    factory = client_factory or (lambda: httpx.AsyncClient(timeout=timeout))

    try:
        async with factory() as client:
            async with client.stream("POST", url, headers=_auth_headers(api_key),
                                     json=body) as response:
                if response.status_code != 200:
                    raw = await response.aread()
                    retry_after = response.headers.get("retry-after")
                    raise ProviderRejected(
                        f"HTTP {response.status_code}: {raw.decode('utf-8', 'replace')[:500]}",
                        status=response.status_code,
                        retry_after_seconds=float(retry_after) if retry_after else None,
                    )
                async for chunk in response.aiter_text():
                    for frame in parser.feed(chunk):
                        for ev in decoder.feed_frame(frame):
                            yield ev
                for frame in parser.close():
                    for ev in decoder.feed_frame(frame):
                        yield ev
    except (ProviderRejected, ProtocolError):
        raise
    except Exception as e:  # noqa: BLE001
        name = type(e).__name__
        if "Timeout" in name:
            raise ProviderTimeout(f"{name}: {e}") from e
        raise TransportError(f"{name}: {e}") from e

    decoder.assert_complete()


def resolve_model(explicit: Optional[str]) -> Optional[str]:
    return explicit or os.environ.get(DEFAULT_MODEL_ENV, "").strip() or None


__all__ = [
    "API_URL",
    "API_VERSION",
    "AnthropicStreamDecoder",
    "DecodedEvent",
    "build_request_body",
    "redacted_headers",
    "resolve_model",
    "stream_messages",
]
