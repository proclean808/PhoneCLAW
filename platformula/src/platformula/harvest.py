"""pla-sources — the source harvester.

Emits three files under sources/:

  urls.jsonl       every plain-URL discovery edge (append-only, never deduped)
  citations.jsonl  every citation / web-source discovery edge
  sources.jsonl    one record per distinct canonical URL, carrying *all* of the
                   provenance edges that discovered it

Dedup is on content, never on provenance: two messages linking the same URL
collapse into one source record with two provenance edges.
"""

from __future__ import annotations

import os
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .config import Workspace
from .urlcanon import canonicalize, content_hash
from .util import iter_jsonl, read_json, stable_id, utcnow, write_jsonl

EDGE_SCHEMA = "platformula.discovery-edge/v1"
SOURCE_SCHEMA = "platformula.source-record/v1"


def thread_files(ws: Workspace) -> List[str]:
    base = ws.path("threads")
    out: List[str] = []
    for dirpath, _dirs, files in os.walk(base):
        for name in sorted(files):
            if name.endswith(".json"):
                out.append(os.path.join(dirpath, name))
    return sorted(out)


def _edge_id(url: str, thread: Optional[str], message: Optional[str], pointer: Optional[str], src_from: str) -> str:
    return stable_id("edge", url, thread, message, pointer, src_from)


def _source_id(content_hash_hex: str) -> str:
    return stable_id("src", content_hash_hex)


def edges_from_thread(thread: Dict[str, Any], discovered_at: str) -> List[Dict[str, Any]]:
    provider = thread.get("provider") or "unknown"
    thread_id = thread.get("thread_id")
    source_sha = (thread.get("provenance") or {}).get("source_sha256")
    out: List[Dict[str, Any]] = []
    buckets: Iterable[Tuple[str, str]] = (("urls", "url"), ("citations", "citation"), ("web_sources", "web_source"))
    for key, default_kind in buckets:
        for item in thread.get(key) or []:
            url = item.get("url")
            if not url:
                continue
            canonical = item.get("canonical_url") or canonicalize(url)
            kind = item.get("kind") or default_kind
            if key == "citations" and kind == "url":
                kind = "citation"
            if key == "web_sources" and kind in ("url", "citation"):
                kind = "web_source"
            message = item.get("message_id")
            pointer = item.get("pointer")
            discovered_from = item.get("discovered_from") or "unknown"
            chash = content_hash(canonical)
            out.append(
                {
                    "schema": EDGE_SCHEMA,
                    "edge_id": _edge_id(url, thread_id, message, pointer, discovered_from),
                    "source_id": _source_id(chash),
                    "url": url,
                    "canonical_url": canonical,
                    "provider": provider,
                    "thread": thread_id,
                    "source": pointer,
                    "message": message,
                    "discovered_at": discovered_at,
                    "discovered_from": discovered_from,
                    "pointer": pointer,
                    "kind": kind,
                    "title": item.get("title"),
                    "snippet": item.get("snippet"),
                    "opened": False,
                    "captured": False,
                    "content_hash": chash,
                    "content_hash_kind": "canonical_url_sha256",
                    "status": "discovered",
                    "source_file_sha256": source_sha,
                }
            )
    return out


def _merge_edges(existing: List[Dict[str, Any]], fresh: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep every distinct discovery edge; keep the earliest discovered_at."""
    merged: Dict[str, Dict[str, Any]] = {}
    for edge in existing:
        eid = edge.get("edge_id")
        if eid:
            merged[eid] = edge
    for edge in fresh:
        eid = edge["edge_id"]
        if eid in merged:
            prior = merged[eid]
            edge = dict(edge)
            edge["discovered_at"] = prior.get("discovered_at", edge["discovered_at"])
            for keep in ("opened", "captured", "status", "content_hash", "content_hash_kind"):
                if keep in prior:
                    edge[keep] = prior[keep]
            merged[eid] = edge
        else:
            merged[eid] = edge
    return [merged[k] for k in sorted(merged)]


def _fold_sources(edges: List[Dict[str, Any]], previous: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_hash: Dict[str, Dict[str, Any]] = {}
    for edge in edges:
        chash = edge["content_hash"]
        prov_edge = {
            "edge_id": edge["edge_id"],
            "url": edge["url"],
            "provider": edge["provider"],
            "thread": edge["thread"],
            "source": edge["source"],
            "discovered_at": edge["discovered_at"],
            "discovered_from": edge["discovered_from"],
            "pointer": edge.get("pointer"),
            "kind": edge.get("kind"),
            "title": edge.get("title"),
            "snippet": edge.get("snippet"),
            "source_file_sha256": edge.get("source_file_sha256"),
        }
        rec = by_hash.get(chash)
        if rec is None:
            prior = previous.get(chash, {})
            rec = {
                "schema": SOURCE_SCHEMA,
                "source_id": _source_id(chash),
                "url": edge["url"],
                "canonical_url": edge["canonical_url"],
                "provider": edge["provider"],
                "thread": edge["thread"],
                "source": edge["source"],
                "discovered_at": prior.get("discovered_at", edge["discovered_at"]),
                "last_discovered_at": edge["discovered_at"],
                "discovered_from": edge["discovered_from"],
                "kind": edge.get("kind", "url"),
                "opened": bool(prior.get("opened", False)),
                "opened_at": prior.get("opened_at"),
                "captured": bool(prior.get("captured", False)),
                "captured_at": prior.get("captured_at"),
                "capture_path": prior.get("capture_path"),
                "content_hash": prior.get("content_hash", chash),
                "content_hash_kind": prior.get("content_hash_kind", "canonical_url_sha256"),
                "status": prior.get("status", "discovered"),
                "discovery_count": 0,
                "provenance_edges": [],
            }
            by_hash[chash] = rec
        known = {e["edge_id"] for e in rec["provenance_edges"]}
        if prov_edge["edge_id"] not in known:
            rec["provenance_edges"].append(prov_edge)
        if edge["discovered_at"] < rec["discovered_at"]:
            rec["discovered_at"] = edge["discovered_at"]
        if edge["discovered_at"] > rec["last_discovered_at"]:
            rec["last_discovered_at"] = edge["discovered_at"]
        if rec["kind"] == "url" and edge.get("kind") in ("citation", "web_source"):
            rec["kind"] = edge["kind"]

    # Carry forward sources whose thread was removed: provenance is never dropped.
    for chash, prior in previous.items():
        if chash not in by_hash:
            by_hash[chash] = prior

    for rec in by_hash.values():
        rec["provenance_edges"].sort(key=lambda e: (e["discovered_at"], e["edge_id"]))
        rec["discovery_count"] = len(rec["provenance_edges"])
    return [by_hash[k] for k in sorted(by_hash)]


def run(ws: Workspace, discovered_at: Optional[str] = None) -> Dict[str, Any]:
    ws.ensure()
    discovered_at = discovered_at or utcnow()

    fresh_urls: List[Dict[str, Any]] = []
    fresh_cites: List[Dict[str, Any]] = []
    threads_scanned = 0
    for path in thread_files(ws):
        thread = read_json(path)
        if not isinstance(thread, dict) or thread.get("schema") != "platformula.thread/v1":
            continue
        threads_scanned += 1
        for edge in edges_from_thread(thread, discovered_at):
            if edge["kind"] == "url":
                fresh_urls.append(edge)
            else:
                fresh_cites.append(edge)

    url_edges = _merge_edges(list(iter_jsonl(ws.urls_jsonl)), fresh_urls)
    cite_edges = _merge_edges(list(iter_jsonl(ws.citations_jsonl)), fresh_cites)

    previous = {r["content_hash"]: r for r in iter_jsonl(ws.sources_jsonl) if r.get("content_hash")}
    sources = _fold_sources(url_edges + cite_edges, previous)

    write_jsonl(ws.urls_jsonl, url_edges)
    write_jsonl(ws.citations_jsonl, cite_edges)
    write_jsonl(ws.sources_jsonl, sources)

    summary = {
        "schema": "platformula.harvest-result/v1",
        "harvested_at": discovered_at,
        "workspace": ws.root,
        "threads_scanned": threads_scanned,
        "url_edges": len(url_edges),
        "citation_edges": len(cite_edges),
        "sources": len(sources),
        "provenance_edges": sum(r["discovery_count"] for r in sources),
        "files": {
            "urls": ws.urls_jsonl,
            "citations": ws.citations_jsonl,
            "sources": ws.sources_jsonl,
        },
    }
    from .util import write_json

    write_json(ws.path("state", "last-harvest.json"), summary)
    return summary
