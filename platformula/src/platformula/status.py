"""pla-status — one honest view of the whole system.

Every line is either backed by a probe in this run or explicitly marked
NOT_PROBED / BLOCKED_*. Nothing is assumed installed.
"""

from __future__ import annotations

import os
import subprocess
from typing import Any, Dict, List, Optional

from . import __version__, discovery
from .config import Workspace, repo_root
from .piecepipe import verify as pipe_verify
from .threadlocker import list_all as list_work_threads, verify_doc as verify_work_thread
from .util import iter_jsonl, read_json, utcnow

OK = "OK"
BLOCKED = "BLOCKED"


def _git(args: List[str]) -> Optional[str]:
    try:
        proc = subprocess.run(["git"] + args, cwd=repo_root(), capture_output=True, text=True, timeout=10)
        if proc.returncode == 0:
            return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return None


def repo_status() -> Dict[str, Any]:
    head = _git(["rev-parse", "HEAD"])
    return {
        "root": repo_root(),
        "is_git": head is not None,
        "commit": head,
        "branch": _git(["rev-parse", "--abbrev-ref", "HEAD"]),
        "dirty_files": len((_git(["status", "--porcelain"]) or "").splitlines()),
        "runtime_version": __version__,
    }


def workspace_status(ws: Workspace) -> Dict[str, Any]:
    return {
        "root": ws.root,
        "exists": ws.exists(),
        "missing_dirs": ws.missing(),
        "env_override": os.environ.get("PLATFORMULA_HOME"),
    }


def counts(ws: Workspace) -> Dict[str, Any]:
    from .harvest import thread_files

    threads = thread_files(ws)
    sources = list(iter_jsonl(ws.sources_jsonl))
    urls = list(iter_jsonl(ws.urls_jsonl))
    citations = list(iter_jsonl(ws.citations_jsonl))
    donors = {r.get("donor_id") for r in iter_jsonl(ws.ingest_manifest) if r.get("donor_id")}
    artifact_meta = ws.path("artifacts", "meta")
    artifact_count = 0
    if os.path.isdir(artifact_meta):
        for _dirpath, _dirs, files in os.walk(artifact_meta):
            artifact_count += sum(1 for f in files if f.endswith(".json"))
    return {
        "threads": len(threads),
        "sources": len(sources),
        "url_edges": len(urls),
        "citation_edges": len(citations),
        "citations": len([c for c in citations if c.get("kind") == "citation"]),
        "web_sources": len([c for c in citations if c.get("kind") == "web_source"]),
        "provenance_edges": sum(int(s.get("discovery_count") or 0) for s in sources),
        "artifacts": artifact_count,
        "donors": len(donors),
    }


def piecepipe_status(ws: Workspace) -> Dict[str, Any]:
    base = ws.path("piecepipe")
    pipes: List[Dict[str, Any]] = []
    if os.path.isdir(base):
        for name in sorted(os.listdir(base)):
            pipe_dir = os.path.join(base, name)
            if not os.path.isfile(os.path.join(pipe_dir, "manifest.json")):
                continue
            report = pipe_verify(pipe_dir)
            pipes.append(
                {
                    "pipe": name,
                    "ok": report.ok,
                    "piece_count": report.piece_count,
                    "failures": [f.code for f in report.failures],
                }
            )
    return {
        "implemented": True,
        "pipes": len(pipes),
        "verified_ok": sum(1 for p in pipes if p["ok"]),
        "failed": [p for p in pipes if not p["ok"]],
        "detail": pipes,
    }


def threadlocker_status(ws: Workspace) -> Dict[str, Any]:
    docs = list_work_threads(ws)
    reports = [verify_work_thread(doc, ws) for doc in docs]
    return {
        "implemented": True,
        "work_threads": len(docs),
        "verified_ok": sum(1 for r in reports if r.ok),
        "failures": [r.as_dict() for r in reports if not r.ok],
        "locked": sum(1 for d in docs if d.get("lock", {}).get("locked")),
    }


def collect(ws: Workspace, *, probe: bool = True) -> Dict[str, Any]:
    ws.ensure()
    report: Dict[str, Any] = {
        "schema": "platformula.status/v1",
        "generated_at": utcnow(),
        "repo": repo_status(),
        "workspace": workspace_status(ws),
        "counts": counts(ws),
        "piecepipe": piecepipe_status(ws),
        "threadlocker": threadlocker_status(ws),
    }
    if probe:
        hermes = discovery.discover_hermes()
        obsidian = discovery.discover_obsidian()
        ollama = discovery.discover_ollama()
        exporter = discovery.discover_ai_exporter(ws)
        for rep in (hermes, obsidian, ollama, exporter):
            discovery.write_evidence(ws, rep)
        report["hermes"] = {
            "status": hermes["status"],
            "cli": hermes["cli"]["bin"],
            "cli_subcommands": hermes["cli"]["subcommands"],
            "mcp_servers": [s["name"] for s in hermes["mcp"]["servers"]],
            "evidence": ws.path("evidence", "hermes-discovery.json"),
        }
        report["obsidian"] = {
            "status": obsidian["status"],
            "vaults": [v["vault"] for v in obsidian["vaults"]],
            "paths_scanned": len(obsidian["paths_scanned"]),
            "evidence": ws.path("evidence", "obsidian-discovery.json"),
        }
        report["ollama"] = {
            "status": ollama["status"],
            "bin": ollama["bin"],
            "endpoint": ollama["endpoint"],
            "endpoint_reachable": ollama["endpoint_reachable"],
            "models": ollama["models"],
            "evidence": ws.path("evidence", "ollama-discovery.json"),
        }
        report["ai_exporter"] = {
            "status": exporter["status"],
            "bin": exporter["bin"],
            "drop_count": exporter["drop_count"],
            "evidence": ws.path("evidence", "ai_exporter-discovery.json"),
        }
    else:
        for key in ("hermes", "obsidian", "ollama", "ai_exporter"):
            report[key] = {"status": "NOT_PROBED"}

    index_manifest = read_json(ws.path("index", "index.json"))
    report["indexes"] = (
        {item["index"]: item["count"] for item in index_manifest.get("indexes", [])}
        if index_manifest
        else {"status": "NOT_GENERATED"}
    )
    from .indexer import _storage  # storage adapters, with runtime verification

    report["storage_adapters"] = [
        {
            "id": adapter["id"],
            "name": adapter["name"],
            "declared_status": adapter["status"],
            "runtime_status": adapter.get("runtime_status", "NOT_PROBED"),
            "verified": bool(adapter.get("verified")),
        }
        for adapter in _storage(ws)
    ]
    report["sideclaw"] = {
        "status": "DECLARED_CONTRACT_ONLY",
        "contract": os.path.join(repo_root(), "sideclaw", "SIDECLAW.md"),
    }
    blockers = []
    for key in ("hermes", "obsidian", "ollama", "ai_exporter"):
        status = report[key].get("status", "")
        if status.startswith("BLOCKED") or status == "NOT_PROBED":
            blockers.append("%s: %s" % (key, status))
    report["blockers"] = blockers
    return report


def _mark(status: str) -> str:
    if status in ("PRESENT", "VERIFIED", "OK", "AVAILABLE", "WRITABLE"):
        return "[ OK ]"
    if status.startswith("BLOCKED"):
        return "[BLOCK]"
    if status in ("NOT_PROBED", "NOT_GENERATED"):
        return "[ -- ]"
    return "[WARN ]"


def render(report: Dict[str, Any]) -> str:
    lines: List[str] = []
    add = lines.append
    add("PLATFORMULA STATUS  %s" % report["generated_at"])
    add("=" * 64)
    repo = report["repo"]
    add("%s repo           %s @ %s (%s) dirty=%d" % (
        _mark(OK if repo["is_git"] else "BLOCKED"),
        os.path.basename(repo["root"]),
        (repo["commit"] or "?")[:12],
        repo["branch"],
        repo["dirty_files"],
    ))
    ws = report["workspace"]
    add("%s workspace      %s exists=%s missing_dirs=%d" % (
        _mark(OK if ws["exists"] else "BLOCKED"), ws["root"], ws["exists"], len(ws["missing_dirs"])
    ))
    for key, label in (
        ("hermes", "Hermes"),
        ("ollama", "Ollama"),
        ("ai_exporter", "AI Exporter"),
        ("obsidian", "Obsidian"),
    ):
        section = report.get(key, {})
        detail = ""
        if key == "hermes" and section.get("cli"):
            detail = " cli=%s mcp=%s" % (section["cli"], section.get("mcp_servers"))
        if key == "ollama" and section.get("bin"):
            detail = " bin=%s models=%d" % (section["bin"], len(section.get("models", [])))
        if key == "obsidian" and section.get("vaults"):
            detail = " vaults=%s" % section["vaults"]
        if key == "ai_exporter":
            detail = " drops=%s" % section.get("drop_count")
        add("%s %-14s %s%s" % (_mark(section.get("status", "")), label, section.get("status"), detail))
    pp = report["piecepipe"]
    add("%s PiecePipe      pipes=%d verified_ok=%d failed=%d" % (
        _mark(OK if not pp["failed"] else "WARN"), pp["pipes"], pp["verified_ok"], len(pp["failed"])
    ))
    tl = report["threadlocker"]
    add("%s ThreadLocker   work_threads=%d verified_ok=%d locked=%d failures=%d" % (
        _mark(OK if not tl["failures"] else "WARN"),
        tl["work_threads"], tl["verified_ok"], tl["locked"], len(tl["failures"]),
    ))
    counts_ = report["counts"]
    add("-" * 64)
    add("threads        %d" % counts_["threads"])
    add("sources        %d  (url edges %d, citation edges %d, provenance edges %d)" % (
        counts_["sources"], counts_["url_edges"], counts_["citation_edges"], counts_["provenance_edges"]
    ))
    add("citations      %d  (web sources %d)" % (counts_["citations"], counts_["web_sources"]))
    add("artifacts      %d" % counts_["artifacts"])
    add("donors         %d" % counts_["donors"])
    add("-" * 64)
    add("storage adapters:")
    for adapter in report["storage_adapters"]:
        add("  %s %-22s declared=%-10s runtime=%s" % (
            _mark(adapter["runtime_status"]), adapter["id"], adapter["declared_status"], adapter["runtime_status"]
        ))
    add("indexes: %s" % report["indexes"])
    add("sideclaw: %s" % report["sideclaw"]["status"])
    if report["blockers"]:
        add("-" * 64)
        add("BLOCKERS:")
        for blocker in report["blockers"]:
            add("  - %s" % blocker)
    return "\n".join(lines)
