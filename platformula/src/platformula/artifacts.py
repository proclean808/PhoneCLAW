"""Content-addressed artifact/file store with accumulating provenance."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

from .config import Workspace
from .util import atomic_write_bytes, canonical_hash, read_json, sha256_bytes, stable_id, utcnow, write_json

EXT_BY_LANGUAGE = {
    "python": ".py", "py": ".py", "javascript": ".js", "js": ".js", "typescript": ".ts",
    "ts": ".ts", "tsx": ".tsx", "json": ".json", "bash": ".sh", "sh": ".sh", "shell": ".sh",
    "sql": ".sql", "yaml": ".yaml", "yml": ".yaml", "html": ".html", "css": ".css",
    "kotlin": ".kt", "java": ".java", "go": ".go", "rust": ".rs", "rs": ".rs",
    "markdown": ".md", "md": ".md", "c": ".c", "cpp": ".cpp", "toml": ".toml",
}


def _ext(language: Optional[str], name: Optional[str]) -> str:
    if name and "." in os.path.basename(name):
        return os.path.splitext(name)[1][:12]
    if language:
        return EXT_BY_LANGUAGE.get(language.strip().lower(), ".txt")
    return ".txt"


def blob_path(ws: Workspace, content_sha256: str, ext: str) -> str:
    return ws.path("artifacts", "blobs", content_sha256[:2], content_sha256 + ext)


def meta_path(ws: Workspace, content_sha256: str) -> str:
    return ws.path("artifacts", "meta", content_sha256[:2], content_sha256 + ".json")


def store(
    ws: Workspace,
    content: bytes,
    *,
    kind: str,
    provenance: Dict[str, Any],
    language: Optional[str] = None,
    title: Optional[str] = None,
    name: Optional[str] = None,
    mime: Optional[str] = None,
    thread_id: Optional[str] = None,
    message_id: Optional[str] = None,
    provider: Optional[str] = None,
) -> Dict[str, Any]:
    """Write bytes once; append one provenance edge per discovery.

    Returns the artifact stub embedded in the thread document.
    """
    digest = sha256_bytes(content)
    ext = _ext(language, name or title)
    bpath = blob_path(ws, digest, ext)
    if not os.path.exists(bpath):
        atomic_write_bytes(bpath, content)

    edge = {
        "thread": thread_id,
        "message": message_id,
        "provider": provider,
        "kind": kind,
        "language": language,
        "title": title,
        "name": name,
        "recorded_at": utcnow(),
        "provenance": provenance,
    }
    edge["edge_id"] = stable_id(
        "aedge", digest, thread_id, message_id, provenance.get("source_sha256"), provenance.get("source_pointer")
    )

    mpath = meta_path(ws, digest)
    meta = read_json(mpath) or {
        "schema": "platformula.artifact/v1",
        "artifact_id": stable_id("art", digest),
        "content_sha256": digest,
        "size": len(content),
        "stored_path": os.path.relpath(bpath, ws.root),
        "kind": kind,
        "language": language,
        "mime": mime,
        "first_seen_at": utcnow(),
        "provenance_edges": [],
    }
    known = {e.get("edge_id") or canonical_hash(e) for e in meta["provenance_edges"]}
    if edge["edge_id"] not in known:
        meta["provenance_edges"].append(edge)
    meta["last_seen_at"] = utcnow()
    meta["discovery_count"] = len(meta["provenance_edges"])
    write_json(mpath, meta)

    return {
        "artifact_id": meta["artifact_id"],
        "kind": kind,
        "language": language,
        "title": title,
        "name": name,
        "size": len(content),
        "content_sha256": digest,
        "stored_path": os.path.relpath(bpath, ws.root),
        "message_id": message_id,
        "provenance": provenance,
    }


def load_all(ws: Workspace) -> List[Dict[str, Any]]:
    base = ws.path("artifacts", "meta")
    out: List[Dict[str, Any]] = []
    for dirpath, _dirs, files in os.walk(base):
        for name in sorted(files):
            if name.endswith(".json"):
                doc = read_json(os.path.join(dirpath, name))
                if doc:
                    out.append(doc)
    return out
