"""Stdlib-only helpers shared by every Platformula component."""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import re
import tempfile
from typing import Any, Dict, Iterable, Iterator, List, Optional

ZERO_HASH = "0" * 64


def utcnow() -> str:
    """RFC3339 UTC timestamp, second precision, always Z-suffixed."""
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return sha256_bytes(text.encode("utf-8"))


def sha256_file(path: str, chunk: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            blk = fh.read(chunk)
            if not blk:
                break
            h.update(blk)
    return h.hexdigest()


def canonical_json(obj: Any) -> bytes:
    """Deterministic JSON encoding used for every hash we publish."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def canonical_hash(obj: Any) -> str:
    return sha256_bytes(canonical_json(obj))


def stable_id(prefix: str, *parts: Any, length: int = 16) -> str:
    joined = "\x1f".join("" if p is None else str(p) for p in parts)
    return "%s_%s" % (prefix, sha256_text(joined)[:length])


def ensure_dir(path: str) -> str:
    os.makedirs(path, exist_ok=True)
    return path


def atomic_write_bytes(path: str, data: bytes) -> str:
    ensure_dir(os.path.dirname(path) or ".")
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".", prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    return path


def write_json(path: str, obj: Any, pretty: bool = True) -> str:
    if pretty:
        data = (json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
    else:
        data = canonical_json(obj) + b"\n"
    return atomic_write_bytes(path, data)


def read_json(path: str, default: Any = None) -> Any:
    if not os.path.exists(path):
        return default
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def read_jsonl(path: str) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not os.path.exists(path):
        return out
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            out.append(json.loads(line))
    return out


def iter_jsonl(path: str) -> Iterator[Dict[str, Any]]:
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                yield json.loads(line)


def write_jsonl(path: str, records: Iterable[Dict[str, Any]]) -> str:
    buf = bytearray()
    for rec in records:
        buf += canonical_json(rec) + b"\n"
    return atomic_write_bytes(path, bytes(buf))


def append_jsonl(path: str, records: Iterable[Dict[str, Any]]) -> int:
    ensure_dir(os.path.dirname(path) or ".")
    n = 0
    with open(path, "a", encoding="utf-8") as fh:
        for rec in records:
            fh.write(canonical_json(rec).decode("utf-8") + "\n")
            n += 1
    return n


_URL_RE = re.compile(
    r"""(?xi)
    \b(?:https?://|www\.)
    [^\s<>"'`\]\)\}]+
    """
)

_TRAILING_PUNCT = ".,;:!?'\"`*_)]}>"


def extract_urls(text: str) -> List[str]:
    """Extract URL-looking spans from free text, trimming markdown/prose noise."""
    if not text:
        return []
    found: List[str] = []
    for raw in _URL_RE.findall(text):
        url = raw
        while url and url[-1] in _TRAILING_PUNCT:
            url = url[:-1]
        if not url:
            continue
        if url.lower().startswith("www."):
            url = "http://" + url
        found.append(url)
    return found


def truncate(text: str, limit: int = 240) -> str:
    if text is None:
        return ""
    text = str(text)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def deep_get(obj: Any, *path: str, default: Any = None) -> Any:
    cur = obj
    for key in path:
        if isinstance(cur, dict) and key in cur:
            cur = cur[key]
        else:
            return default
    return cur


def walk(obj: Any, _path: str = "$") -> Iterator[tuple]:
    """Yield (json_path, value) for every node in a JSON document."""
    yield (_path, obj)
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from walk(v, "%s.%s" % (_path, k))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from walk(v, "%s[%d]" % (_path, i))


def first_str(obj: Any, keys: Iterable[str]) -> Optional[str]:
    if not isinstance(obj, dict):
        return None
    for k in keys:
        v = obj.get(k)
        if isinstance(v, str) and v.strip():
            return v
    return None


def to_iso(value: Any) -> Optional[str]:
    """Best-effort timestamp normalization; returns None rather than guessing."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        try:
            secs = float(value)
        except (TypeError, ValueError):
            return None
        if secs > 1e12:  # milliseconds
            secs = secs / 1000.0
        try:
            return (
                _dt.datetime.fromtimestamp(secs, _dt.timezone.utc)
                .replace(microsecond=0)
                .isoformat()
                .replace("+00:00", "Z")
            )
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            dt = _dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return raw  # keep the original string, never invent a parse
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_dt.timezone.utc)
        return dt.astimezone(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    return None
