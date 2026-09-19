"""Capability discovery. Absence is reported as absence — nothing is fabricated.

Every probe records what was looked for, where, and what was actually observed.
No component is marked present without a concrete artifact (a binary on PATH, a
marker file, a live socket, or a byte-verified round trip).
"""

from __future__ import annotations

import glob
import json
import os
import shutil
import socket
import subprocess
import time
from typing import Any, Dict, List, Optional

from .config import Workspace
from .util import ensure_dir, sha256_bytes, sha256_text, utcnow, write_json

SCHEMA = "platformula.discovery/v1"


def _probe(cls: str, probe: str, found: bool, evidence: str, extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    rec = {"class": cls, "probe": probe, "found": bool(found), "evidence": evidence}
    if extra:
        rec.update(extra)
    return rec


def probe_env(names: List[str]) -> List[Dict[str, Any]]:
    out = []
    for name in names:
        value = os.environ.get(name)
        out.append(_probe("env", name, bool(value), ("set to %r" % value) if value else "unset"))
    return out


def probe_bin(names: List[str]) -> List[Dict[str, Any]]:
    out = []
    for name in names:
        path = shutil.which(name)
        out.append(_probe("bin", name, bool(path), path or "not on PATH"))
    return out


def probe_paths(paths: List[str]) -> List[Dict[str, Any]]:
    out = []
    for raw in paths:
        path = os.path.expanduser(os.path.expandvars(raw))
        exists = os.path.exists(path)
        kind = "dir" if os.path.isdir(path) else ("file" if os.path.isfile(path) else "absent")
        out.append(_probe("path", raw, exists, "%s (%s)" % (path, kind)))
    return out


def probe_tcp(host: str, port: int, timeout: float = 0.35) -> Dict[str, Any]:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return _probe("tcp", "%s:%d" % (host, port), True, "connect succeeded")
    except OSError as exc:
        return _probe("tcp", "%s:%d" % (host, port), False, "connect failed: %s" % exc)


def _run(cmd: List[str], timeout: float = 8.0) -> Dict[str, Any]:
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=timeout, text=True)
        return {
            "argv": cmd,
            "exit_code": proc.returncode,
            "stdout": proc.stdout[:8000],
            "stderr": proc.stderr[:4000],
            "ran": True,
        }
    except (OSError, subprocess.SubprocessError) as exc:
        return {"argv": cmd, "ran": False, "error": "%s: %s" % (type(exc).__name__, exc)}


# ------------------------------------------------------------------ hermes
HERMES_ENV = ["HERMES_HOME", "HERMES_BIN", "HERMES_MCP_URL", "HERMES_CONFIG"]
HERMES_BINS = ["hermes", "hermes-cli", "hermesc"]
HERMES_PATHS = ["~/.hermes", "~/hermes", "/opt/hermes", "/usr/local/lib/hermes", "$PREFIX/opt/hermes"]
MCP_CONFIGS = ["~/.claude.json", "~/.config/claude/*.json", "~/.config/mcp/*.json", "./.mcp.json", "$HERMES_CONFIG"]

_SUBCOMMAND_HINT = ("commands:", "subcommands:", "available commands")


def _parse_subcommands(text: str) -> List[str]:
    out: List[str] = []
    capture = False
    for line in (text or "").splitlines():
        low = line.strip().lower()
        if any(low.startswith(h) for h in _SUBCOMMAND_HINT):
            capture = True
            continue
        if capture:
            if not line.strip():
                if out:
                    break
                continue
            if not line.startswith((" ", "\t")):
                break
            token = line.strip().split()[0].strip(",")
            if token and not token.startswith("-"):
                out.append(token)
    return out


def discover_hermes() -> Dict[str, Any]:
    probes: List[Dict[str, Any]] = []
    probes += probe_env(HERMES_ENV)
    probes += probe_bin(HERMES_BINS)
    probes += probe_paths(HERMES_PATHS)

    cli: Dict[str, Any] = {"found": False, "bin": None, "version": None, "subcommands": [], "invocations": []}
    binary = next((p["evidence"] for p in probes if p["class"] == "bin" and p["found"]), None)
    if binary:
        cli["found"] = True
        cli["bin"] = binary
        for args in (["--version"], ["--help"]):
            run = _run([binary] + args)
            cli["invocations"].append(run)
            if run.get("ran") and run.get("exit_code") == 0:
                if args == ["--version"]:
                    cli["version"] = (run["stdout"] or run["stderr"]).strip().splitlines()[:1]
                else:
                    cli["subcommands"] = _parse_subcommands(run["stdout"] or run["stderr"])

    mcp: Dict[str, Any] = {"found": False, "servers": [], "config_files_scanned": []}
    for pattern in MCP_CONFIGS:
        expanded = os.path.expanduser(os.path.expandvars(pattern))
        if "$" in expanded:
            continue
        for path in sorted(glob.glob(expanded)):
            mcp["config_files_scanned"].append(path)
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    doc = json.load(fh)
            except (OSError, ValueError):
                continue
            servers = doc.get("mcpServers") if isinstance(doc, dict) else None
            if isinstance(servers, dict):
                for name, spec in servers.items():
                    if "hermes" in name.lower() or "hermes" in json.dumps(spec).lower():
                        mcp["found"] = True
                        mcp["servers"].append({"name": name, "config_file": path, "spec": spec})
            projects = doc.get("projects") if isinstance(doc, dict) else None
            if isinstance(projects, dict):
                for proj, spec in projects.items():
                    sub = spec.get("mcpServers") if isinstance(spec, dict) else None
                    if isinstance(sub, dict):
                        for name, srv in sub.items():
                            if "hermes" in name.lower():
                                mcp["found"] = True
                                mcp["servers"].append(
                                    {"name": name, "config_file": path, "project": proj, "spec": srv}
                                )

    status = "PRESENT" if (cli["found"] or mcp["found"]) else "BLOCKED_HERMES_NOT_FOUND"
    return {
        "schema": SCHEMA,
        "subject": "hermes",
        "checked_at": utcnow(),
        "status": status,
        "probes": probes,
        "cli": cli,
        "mcp": mcp,
    }


# ---------------------------------------------------------------- obsidian
OBSIDIAN_ENV = ["OBSIDIAN_VAULT", "PLATFORMULA_OBSIDIAN_VAULT"]
OBSIDIAN_CANDIDATES = [
    "/storage/emulated/0/Obsidian",
    "/storage/emulated/0/Documents/Obsidian",
    "/storage/emulated/0/Documents",
    "/sdcard/Obsidian",
    "/sdcard/Documents/Obsidian",
    "~/storage/shared/Obsidian",
    "~/storage/shared/Documents/Obsidian",
    "~/storage/shared/Documents",
    "~/Obsidian",
    "~/Documents/Obsidian",
    "~/vaults",
]
ANDROID_MARKERS = [
    "/data/data/md.obsidian",
    "/data/data/com.termux",
    "/storage/emulated/0",
    "/sdcard",
    "/system/build.prop",
]


def _is_vault(path: str) -> Optional[Dict[str, Any]]:
    marker = os.path.join(path, ".obsidian")
    if os.path.isdir(marker):
        app_json = os.path.join(marker, "app.json")
        return {
            "vault": os.path.abspath(path),
            "marker": marker,
            "confidence": "high" if os.path.isfile(app_json) else "medium",
            "app_json": app_json if os.path.isfile(app_json) else None,
        }
    return None


def discover_obsidian(extra_roots: Optional[List[str]] = None) -> Dict[str, Any]:
    probes: List[Dict[str, Any]] = []
    probes += probe_env(OBSIDIAN_ENV)
    probes.append(
        _probe(
            "platform",
            "android",
            any(os.path.exists(m) for m in ANDROID_MARKERS),
            "markers present: %s"
            % ([m for m in ANDROID_MARKERS if os.path.exists(m)] or "none of %s" % ANDROID_MARKERS),
        )
    )

    candidates: List[str] = []
    for name in OBSIDIAN_ENV:
        value = os.environ.get(name)
        if value:
            candidates.append(value)
    candidates += list(extra_roots or [])
    candidates += OBSIDIAN_CANDIDATES

    vaults: List[Dict[str, Any]] = []
    scanned: List[str] = []
    for raw in candidates:
        path = os.path.expanduser(os.path.expandvars(raw))
        scanned.append(path)
        if not os.path.isdir(path):
            probes.append(_probe("vault-candidate", raw, False, "%s: absent" % path))
            continue
        hit = _is_vault(path)
        if hit:
            probes.append(_probe("vault-candidate", raw, True, "%s: .obsidian marker found" % path, hit))
            vaults.append(hit)
            continue
        # one level down: a vaults/ directory holding several vaults
        found_child = False
        try:
            children = sorted(os.listdir(path))[:200]
        except OSError as exc:
            probes.append(_probe("vault-candidate", raw, False, "%s: unreadable (%s)" % (path, exc)))
            continue
        for child in children:
            hit = _is_vault(os.path.join(path, child))
            if hit:
                vaults.append(hit)
                found_child = True
        probes.append(
            _probe(
                "vault-candidate",
                raw,
                found_child,
                "%s: %s" % (path, "child vault(s) found" if found_child else "no .obsidian marker"),
            )
        )

    status = "PRESENT" if vaults else "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND"
    return {
        "schema": SCHEMA,
        "subject": "obsidian",
        "checked_at": utcnow(),
        "status": status,
        "vaults": vaults,
        "paths_scanned": scanned,
        "probes": probes,
    }


def obsidian_roundtrip(vault: str, *, keep_probe: bool = False) -> Dict[str, Any]:
    """Controlled write / read / re-read / hash verification inside a vault.

    Only ever writes under <vault>/_platformula/. Never touches existing notes.
    """
    result: Dict[str, Any] = {
        "schema": SCHEMA,
        "subject": "obsidian-roundtrip",
        "checked_at": utcnow(),
        "vault": os.path.abspath(vault),
        "status": "FAILED",
        "steps": [],
    }
    if not _is_vault(vault):
        result["status"] = "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND"
        result["steps"].append({"step": "marker", "ok": False, "detail": "no .obsidian marker at %s" % vault})
        return result

    folder = os.path.join(vault, "_platformula")
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    note = os.path.join(folder, "_pla-probe-%s-%d.md" % (stamp, os.getpid()))
    body = (
        "# Platformula probe\n\n"
        "- written_at: %s\n- probe_id: %s\n\n"
        "This note is written by `pla-obsidian probe`. Safe to delete.\n"
    ) % (utcnow(), stamp)
    payload = body.encode("utf-8")
    expected = sha256_bytes(payload)

    try:
        ensure_dir(folder)
        fd = os.open(note, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, "wb") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        result["steps"].append({"step": "write", "ok": True, "path": note, "bytes": len(payload), "sha256": expected})
    except OSError as exc:
        result["steps"].append({"step": "write", "ok": False, "detail": "%s: %s" % (type(exc).__name__, exc)})
        return result

    try:
        with open(note, "rb") as fh:
            first = fh.read()
        first_hash = sha256_bytes(first)
        result["steps"].append(
            {"step": "read", "ok": first_hash == expected, "sha256": first_hash, "bytes": len(first)}
        )
        with open(note, "rb") as fh:
            second = fh.read()
        second_hash = sha256_bytes(second)
        result["steps"].append(
            {"step": "reread", "ok": second_hash == expected, "sha256": second_hash, "bytes": len(second)}
        )
    except OSError as exc:
        result["steps"].append({"step": "read", "ok": False, "detail": "%s: %s" % (type(exc).__name__, exc)})
        return result
    finally:
        if not keep_probe:
            try:
                os.unlink(note)
                result["steps"].append({"step": "cleanup", "ok": True, "path": note})
            except OSError as exc:
                result["steps"].append({"step": "cleanup", "ok": False, "detail": str(exc)})

    result["expected_sha256"] = expected
    result["status"] = "VERIFIED" if all(s.get("ok") for s in result["steps"] if s["step"] != "cleanup") else "FAILED"
    return result


# ------------------------------------------------------------------ ollama
def discover_ollama() -> Dict[str, Any]:
    probes = probe_bin(["ollama"]) + probe_env(["OLLAMA_HOST"])
    host = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434")
    hostname, _, port = host.replace("http://", "").replace("https://", "").partition(":")
    tcp = probe_tcp(hostname or "127.0.0.1", int(port or 11434))
    probes.append(tcp)
    binary = next((p["evidence"] for p in probes if p["class"] == "bin" and p["found"]), None)
    version = None
    models: List[str] = []
    if binary:
        run = _run([binary, "--version"])
        version = (run.get("stdout") or run.get("stderr") or "").strip() or None
        listed = _run([binary, "list"])
        if listed.get("exit_code") == 0:
            models = [ln.split()[0] for ln in listed["stdout"].splitlines()[1:] if ln.strip()]
    status = "PRESENT" if (binary or tcp["found"]) else "BLOCKED_OLLAMA_NOT_FOUND"
    return {
        "schema": SCHEMA,
        "subject": "ollama",
        "checked_at": utcnow(),
        "status": status,
        "bin": binary,
        "version": version,
        "endpoint": host,
        "endpoint_reachable": tcp["found"],
        "models": models,
        "probes": probes,
    }


# ------------------------------------------------------------- ai exporter
EXPORTER_BINS = ["ai-exporter", "aiexport", "pla-ai-exporter", "chatgpt-exporter"]
EXPORTER_PATHS = ["~/.ai-exporter", "~/ai-exporter", "~/AIExporter"]


def discover_ai_exporter(ws: Workspace) -> Dict[str, Any]:
    probes = probe_bin(EXPORTER_BINS) + probe_env(["AI_EXPORTER_HOME"]) + probe_paths(EXPORTER_PATHS)
    incoming = ws.path("incoming")
    drops: List[str] = []
    if os.path.isdir(incoming):
        for dirpath, _dirs, files in os.walk(incoming):
            for name in sorted(files):
                if not name.startswith("."):
                    drops.append(os.path.relpath(os.path.join(dirpath, name), incoming))
    probes.append(_probe("drops", incoming, bool(drops), "%d file(s) in exports/incoming" % len(drops)))

    binary = next((p["evidence"] for p in probes if p["class"] == "bin" and p["found"]), None)
    if binary:
        status = "PRESENT"
    elif drops:
        status = "UNVERIFIED_EXPORTS_PRESENT"
    else:
        status = "BLOCKED_AI_EXPORTER_NOT_FOUND"
    return {
        "schema": SCHEMA,
        "subject": "ai_exporter",
        "checked_at": utcnow(),
        "status": status,
        "bin": binary,
        "drop_count": len(drops),
        "drops": drops[:50],
        "probes": probes,
    }


def write_evidence(ws: Workspace, report: Dict[str, Any]) -> str:
    return write_json(ws.path("evidence", "%s-discovery.json" % report["subject"]), report)
