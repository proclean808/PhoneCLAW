"""Incremental SSE frame parser.

Pure and synchronous: `feed()` takes whatever bytes arrived and returns whole
frames, buffering any partial tail. That makes it testable against recorded
fixtures split at arbitrary chunk boundaries — which is the point, since real
streams split mid-frame and mid-UTF-8-character.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional


@dataclass(frozen=True)
class SSEFrame:
    event: Optional[str]
    data: str


class SSEParser:
    """Accumulates text and emits complete `event:`/`data:` frames."""

    def __init__(self) -> None:
        self._buffer = ""

    def feed(self, chunk: str) -> List[SSEFrame]:
        self._buffer += chunk
        frames: List[SSEFrame] = []
        # Frames are separated by a blank line. Normalize CRLF first so a
        # provider using \r\n does not silently produce zero frames.
        normalized = self._buffer.replace("\r\n", "\n")
        parts = normalized.split("\n\n")
        self._buffer = parts.pop()  # trailing partial frame stays buffered
        for block in parts:
            frame = self._parse_block(block)
            if frame is not None:
                frames.append(frame)
        return frames

    def close(self) -> List[SSEFrame]:
        """Flush any trailing frame not terminated by a blank line."""
        remainder, self._buffer = self._buffer, ""
        block = remainder.replace("\r\n", "\n").strip()
        if not block:
            return []
        frame = self._parse_block(block)
        return [frame] if frame is not None else []

    @staticmethod
    def _parse_block(block: str) -> Optional[SSEFrame]:
        event: Optional[str] = None
        data_lines: List[str] = []
        for line in block.split("\n"):
            if not line or line.startswith(":"):
                continue  # comment / keep-alive
            if line.startswith("event:"):
                event = line[len("event:"):].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:"):].lstrip())
        if event is None and not data_lines:
            return None
        return SSEFrame(event=event, data="\n".join(data_lines))


__all__ = ["SSEFrame", "SSEParser"]
