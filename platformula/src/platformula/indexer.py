"""Machine-readable monorepo indexes (platformula.index/v1)."""

from __future__ import annotations

import os
import subprocess
from typing import Any, Dict, List, Optional

from . import __version__
from .artifacts import load_all as load_artifacts
from .config import Workspace, contract_dir, repo_root
from .harvest import thread_files
from .schema import load_schema, validate
from .threadlocker import list_all as list_work_threads
from .util import iter_jsonl, read_json, sha256_file, utcnow, write_json

INDEXES = (
    "projects", "threads", "sources", "artifacts", "donors",
    "capabilities", "storage", "builds", "evidence",
)
GENERATOR = "pla-index/%s" % __version__


def index_schema_path() -> str:
    return contract_dir("protocols", "index", "index.schema.json")


def _envelope(name: str, ws: Workspace, items: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "schema": "platformula.index/v1",
        "index": name,
        "generated_at": utcnow(),
        "generator": GENERATOR,
        "workspace": ws.root,
        "count": len(items),
        "truncated": False,
        "items": items,
    }


def _threads(ws: Workspace) -> List[Dict[str, Any]]:
    out = []
    for path in thread_files(ws):
        doc = read_json(path)
        if not isinstance(doc, dict) or doc.get("schema") != "platformula.thread/v1":
            continue
        prov = doc.get("provenance") or {}
        out.append(
            {
                "id": doc["thread_id"],
                "provider": doc.get("provider"),
                "provider_thread_id": doc.get("provider_thread_id"),
                "title": doc.get("title"),
                "created_at": doc.get("created_at"),
                "updated_at": doc.get("updated_at"),
                "ingested_at": doc.get("ingested_at"),
                "counts": doc.get("counts", {}),
                "project": (doc.get("project") or {}).get("name") if doc.get("project") else None,
                "path": os.path.relpath(path, ws.root),
                "source_sha256": prov.get("source_sha256"),
                "donor_id": prov.get("donor_id"),
                "unrecognised_shape": bool(doc.get("unrecognised_shape")),
            }
        )
    return out


def _projects(ws: Workspace, threads: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_name: Dict[str, Dict[str, Any]] = {}
    for thread in threads:
        name = thread.get("project") or "(unassigned)"
        rec = by_name.setdefault(
            name,
            {"id": "proj_%s" % name.strip().lower().replace(" ", "-"), "name": name, "threads": [], "providers": []},
        )
        rec["threads"].append(thread["id"])
        if thread.get("provider") and thread["provider"] not in rec["providers"]:
            rec["providers"].append(thread["provider"])
    base = ws.path("projects")
    if os.path.isdir(base):
        for name in sorted(os.listdir(base)):
            doc = read_json(os.path.join(base, name)) if name.endswith(".json") else None
            if isinstance(doc, dict) and doc.get("name"):
                rec = by_name.setdefault(doc["name"], {"id": doc.get("id") or "proj_" + doc["name"], "name": doc["name"], "threads": [], "providers": []})
                rec["declared"] = True
    for rec in by_name.values():
        rec["thread_count"] = len(rec["threads"])
    return [by_name[k] for k in sorted(by_name)]


def _sources(ws: Workspace) -> List[Dict[str, Any]]:
    out = []
    for rec in iter_jsonl(ws.sources_jsonl):
        out.append(
            {
                "id": rec.get("source_id"),
                "canonical_url": rec.get("canonical_url"),
                "url": rec.get("url"),
                "kind": rec.get("kind"),
                "provider": rec.get("provider"),
                "status": rec.get("status"),
                "opened": rec.get("opened"),
                "captured": rec.get("captured"),
                "content_hash": rec.get("content_hash"),
                "content_hash_kind": rec.get("content_hash_kind"),
                "discovery_count": rec.get("discovery_count"),
                "threads": sorted({e.get("thread") for e in rec.get("provenance_edges", []) if e.get("thread")}),
                "discovered_at": rec.get("discovered_at"),
                "last_discovered_at": rec.get("last_discovered_at"),
            }
        )
    return out


def _artifacts(ws: Workspace) -> List[Dict[str, Any]]:
    out = []
    for doc in load_artifacts(ws):
        out.append(
            {
                "id": doc.get("artifact_id"),
                "content_sha256": doc.get("content_sha256"),
                "kind": doc.get("kind"),
                "language": doc.get("language"),
                "size": doc.get("size"),
                "stored_path": doc.get("stored_path"),
                "discovery_count": doc.get("discovery_count", len(doc.get("provenance_edges", []))),
                "threads": sorted({e.get("thread") for e in doc.get("provenance_edges", []) if e.get("thread")}),
                "first_seen_at": doc.get("first_seen_at"),
                "last_seen_at": doc.get("last_seen_at"),
            }
        )
    return out


def _donors(ws: Workspace) -> List[Dict[str, Any]]:
    by_id: Dict[str, Dict[str, Any]] = {}
    for rec in iter_jsonl(ws.ingest_manifest):
        did = rec.get("donor_id")
        if not did:
            continue
        entry = by_id.setdefault(
            did,
            {
                "id": did,
                "path": rec.get("path"),
                "relpath": rec.get("relpath"),
                "source_sha256": rec.get("source_sha256"),
                "size": rec.get("size"),
                "threads": [],
                "ingests": 0,
                "first_ingested_at": rec.get("ingested_at"),
                "last_ingested_at": rec.get("ingested_at"),
                "original_verified_unchanged": rec.get("original_verified_unchanged"),
            },
        )
        entry["ingests"] += 1
        entry["last_ingested_at"] = rec.get("ingested_at")
        for tid in rec.get("threads", []):
            if tid not in entry["threads"]:
                entry["threads"].append(tid)
    for entry in by_id.values():
        entry["thread_count"] = len(entry["threads"])
    return [by_id[k] for k in sorted(by_id)]


def _registry(kind_file: str) -> List[Dict[str, Any]]:
    doc = read_json(contract_dir("registry", "resources", kind_file)) or {}
    return doc.get("resources", [])


def _capabilities(ws: Workspace) -> List[Dict[str, Any]]:
    declared = _registry("capabilities.json")
    evidence = _evidence_map(ws)
    out = []
    for res in declared:
        rec = dict(res)
        subject = res["id"].split(".", 1)[-1]
        ev = evidence.get(subject) or evidence.get(subject.replace("_", "-"))
        if ev:
            rec["runtime_status"] = ev.get("status")
            rec["evidence_file"] = ev.get("_file")
            rec["verified"] = ev.get("status") in ("PRESENT", "VERIFIED")
        else:
            rec["runtime_status"] = "NOT_PROBED"
        out.append(rec)
    return out


def _storage(ws: Workspace) -> List[Dict[str, Any]]:
    declared = _registry("storage-adapters.json")
    evidence = _evidence_map(ws)
    out = []
    for res in declared:
        rec = dict(res)
        if res["id"] == "storage.local_fs":
            probe = ws.path("state", ".write-probe")
            try:
                with open(probe, "w", encoding="utf-8") as fh:
                    fh.write(utcnow())
                os.unlink(probe)
                rec["runtime_status"] = "WRITABLE"
                rec["verified"] = True
            except OSError as exc:
                rec["runtime_status"] = "NOT_WRITABLE: %s" % exc
                rec["verified"] = False
        elif res["id"] == "storage.obsidian_vault":
            ev = evidence.get("obsidian")
            rec["runtime_status"] = ev.get("status") if ev else "NOT_PROBED"
            rec["verified"] = bool(ev and ev.get("status") == "PRESENT")
            rec["vaults"] = (ev or {}).get("vaults", [])
        elif res["id"] == "storage.piecepipe":
            pipes = _pipes(ws)
            rec["runtime_status"] = "AVAILABLE"
            rec["pipe_count"] = len(pipes)
            rec["verified"] = True
        elif res["id"] == "storage.hermes":
            ev = evidence.get("hermes")
            rec["runtime_status"] = ev.get("status") if ev else "NOT_PROBED"
            rec["verified"] = bool(ev and ev.get("status") == "PRESENT")
        out.append(rec)
    return out


def _pipes(ws: Workspace) -> List[Dict[str, Any]]:
    base = ws.path("piecepipe")
    out = []
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        manifest = os.path.join(base, name, "manifest.json")
        doc = read_json(manifest)
        if isinstance(doc, dict) and doc.get("schema") == "piecepipe.manifest/v1":
            out.append({"pipe": name, "manifest": manifest, "doc": doc})
    return out


def _git(cmd: List[str]) -> Optional[str]:
    try:
        proc = subprocess.run(cmd, cwd=repo_root(), capture_output=True, text=True, timeout=10)
        if proc.returncode == 0:
            return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def _builds(ws: Workspace) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    head = _git(["git", "rev-parse", "HEAD"])
    if head:
        out.append(
            {
                "id": "build_repo_%s" % head[:12],
                "kind": "repo-checkout",
                "commit": head,
                "branch": _git(["git", "rev-parse", "--abbrev-ref", "HEAD"]),
                "dirty": bool(_git(["git", "status", "--porcelain"])),
                "repo_root": repo_root(),
                "recorded_at": utcnow(),
            }
        )
    for pipe in _pipes(ws):
        doc = pipe["doc"]
        out.append(
            {
                "id": "build_pipe_%s" % doc["pipe_id"],
                "kind": "piecepipe",
                "pipe_id": doc["pipe_id"],
                "source": doc["source"]["name"],
                "source_sha256": doc["source"]["sha256"],
                "piece_count": doc["piece_count"],
                "final_chain_hash": doc["final_chain_hash"],
                "created_at": doc["created_at"],
            }
        )
    base = ws.path("builds")
    if os.path.isdir(base):
        for name in sorted(os.listdir(base)):
            if name.endswith(".json"):
                doc = read_json(os.path.join(base, name))
                if isinstance(doc, dict):
                    doc.setdefault("id", "build_%s" % os.path.splitext(name)[0])
                    doc.setdefault("kind", "declared")
                    out.append(doc)
    return out


def _evidence_map(ws: Workspace) -> Dict[str, Dict[str, Any]]:
    base = ws.path("evidence")
    out: Dict[str, Dict[str, Any]] = {}
    if not os.path.isdir(base):
        return out
    for dirpath, _dirs, files in os.walk(base):
        for name in sorted(files):
            if not name.endswith(".json"):
                continue
            path = os.path.join(dirpath, name)
            doc = read_json(path)
            if isinstance(doc, dict) and doc.get("subject"):
                doc = dict(doc)
                doc["_file"] = os.path.relpath(path, ws.root)
                out[doc["subject"]] = doc
    return out


def _evidence(ws: Workspace) -> List[Dict[str, Any]]:
    base = ws.path("evidence")
    out: List[Dict[str, Any]] = []
    if not os.path.isdir(base):
        return out
    for dirpath, _dirs, files in os.walk(base):
        for name in sorted(files):
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, ws.root)
            doc = read_json(path) if name.endswith(".json") else None
            out.append(
                {
                    "id": "ev_%s" % rel.replace("/", "_"),
                    "path": rel,
                    "sha256": sha256_file(path),
                    "size": os.path.getsize(path),
                    "subject": (doc or {}).get("subject"),
                    "status": (doc or {}).get("status"),
                    "checked_at": (doc or {}).get("checked_at"),
                    "schema": (doc or {}).get("schema"),
                }
            )
    return out


def build(ws: Workspace) -> Dict[str, Any]:
    ws.ensure()
    threads = _threads(ws)
    data = {
        "threads": threads,
        "projects": _projects(ws, threads),
        "sources": _sources(ws),
        "artifacts": _artifacts(ws),
        "donors": _donors(ws),
        "capabilities": _capabilities(ws),
        "storage": _storage(ws),
        "builds": _builds(ws),
        "evidence": _evidence(ws),
    }
    schema = load_schema(index_schema_path())
    manifest_items = []
    errors: List[str] = []
    for name in INDEXES:
        envelope = _envelope(name, ws, data[name])
        problems = validate(envelope, schema)
        if problems:
            errors.extend("%s: %s" % (name, p) for p in problems)
        path = ws.path("index", "%s.json" % name)
        write_json(path, envelope)
        manifest_items.append(
            {
                "id": "index_%s" % name,
                "index": name,
                "path": os.path.relpath(path, ws.root),
                "count": envelope["count"],
                "sha256": sha256_file(path),
            }
        )
    manifest = {
        "schema": "platformula.index-manifest/v1",
        "generated_at": utcnow(),
        "generator": GENERATOR,
        "workspace": ws.root,
        "indexes": manifest_items,
        "schema_errors": errors,
    }
    write_json(ws.path("index", "index.json"), manifest)
    return manifest
