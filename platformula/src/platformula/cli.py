"""Command-line front ends for every Platformula tool.

`main(tool, argv)` is dispatched from the thin scripts in platformula/bin/.
Exit codes: 0 success, 1 verification (fail-closed) failure, 2 usage error.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional

from . import __version__, discovery, harvest, indexer, ingest, piecepipe, status as status_mod, threadlocker
from .config import Workspace
from .util import read_json, write_json

EXIT_OK = 0
EXIT_FAIL = 1
EXIT_USAGE = 2


def _ws(args: argparse.Namespace) -> Workspace:
    return Workspace.resolve(getattr(args, "workspace", None))


def _emit(obj: Any, as_json: bool, text: Optional[str] = None) -> None:
    if as_json:
        print(json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False))
    else:
        print(text if text is not None else json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False))


def _common(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--workspace", "-W", default=None, help="workspace root (default $PLATFORMULA_HOME or ~/Platformula)")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--version", action="version", version="platformula %s" % __version__)


# --------------------------------------------------------------- ingest-ai
def cmd_ingest(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-ingest-ai", description="Normalize AI exports into threads/sources/artifacts.")
    _common(parser)
    parser.add_argument("--incoming", default=None, help="input dir (default <workspace>/exports/incoming)")
    parser.add_argument("--force", action="store_true", help="re-ingest inputs already in the manifest")
    parser.add_argument("--no-blobs", action="store_true", help="index artifacts without writing blob files")
    parser.add_argument("--no-harvest", action="store_true", help="skip the source harvest pass")
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args(argv)

    ws = _ws(args)
    result = ingest.run(ws, args.incoming, force=args.force, store_blobs=not args.no_blobs, limit=args.limit)
    payload = result.as_dict()
    if not args.no_harvest:
        payload["harvest"] = harvest.run(ws)
    text = (
        "ingested %d/%d input(s) -> %d thread(s)\n"
        "  artifacts=%d files=%d urls=%d citations=%d web_sources=%d\n"
        "  threads dir: %s\n  sources dir: %s\n  artifacts dir: %s"
    ) % (
        payload["inputs_ingested"], payload["inputs_seen"], payload["thread_count"],
        payload["artifacts"], payload["files"], payload["urls"], payload["citations"], payload["web_sources"],
        ws.path("threads"), ws.path("sources"), ws.path("artifacts"),
    )
    if payload["errors"]:
        text += "\n  errors: %d (see --json)" % len(payload["errors"])
    if payload.get("harvest"):
        h = payload["harvest"]
        text += "\n  harvest: sources=%d url_edges=%d citation_edges=%d provenance_edges=%d" % (
            h["sources"], h["url_edges"], h["citation_edges"], h["provenance_edges"]
        )
    _emit(payload, args.json, text)
    return EXIT_FAIL if payload["errors"] else EXIT_OK


# ----------------------------------------------------------------- sources
def cmd_sources(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-sources", description="Source harvester over normalized threads.")
    sub = parser.add_subparsers(dest="cmd")
    for name in ("harvest", "stats", "list"):
        p = sub.add_parser(name)
        _common(p)
        if name == "list":
            p.add_argument("--kind", choices=["url", "citation", "web_source"], default=None)
            p.add_argument("--limit", type=int, default=50)
    args = parser.parse_args(argv or ["harvest"])
    if not args.cmd:
        parser.print_help()
        return EXIT_USAGE
    ws = _ws(args)

    if args.cmd == "harvest":
        summary = harvest.run(ws)
        _emit(
            summary,
            args.json,
            "harvested %d thread(s): %d source(s), %d url edge(s), %d citation edge(s), %d provenance edge(s)\n  %s\n  %s\n  %s"
            % (
                summary["threads_scanned"], summary["sources"], summary["url_edges"],
                summary["citation_edges"], summary["provenance_edges"],
                summary["files"]["urls"], summary["files"]["citations"], summary["files"]["sources"],
            ),
        )
        return EXIT_OK

    from .util import iter_jsonl

    records = list(iter_jsonl(ws.sources_jsonl))
    if args.cmd == "stats":
        by_status: Dict[str, int] = {}
        by_kind: Dict[str, int] = {}
        for rec in records:
            by_status[rec.get("status", "?")] = by_status.get(rec.get("status", "?"), 0) + 1
            by_kind[rec.get("kind", "?")] = by_kind.get(rec.get("kind", "?"), 0) + 1
        payload = {
            "sources": len(records),
            "provenance_edges": sum(int(r.get("discovery_count") or 0) for r in records),
            "by_status": by_status,
            "by_kind": by_kind,
        }
        _emit(payload, args.json, "\n".join("%-14s %s" % (k, v) for k, v in payload.items()))
        return EXIT_OK

    filtered = [r for r in records if not args.kind or r.get("kind") == args.kind][: args.limit]
    _emit(
        filtered,
        args.json,
        "\n".join(
            "%-8s %-3d %s" % (r.get("kind"), r.get("discovery_count", 0), r.get("canonical_url")) for r in filtered
        ),
    )
    return EXIT_OK


# --------------------------------------------------------------- piecepipe
def cmd_piecepipe(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-piecepipe", description="Hash-chained piece store. Verification is fail-closed.")
    sub = parser.add_subparsers(dest="cmd")

    p_pack = sub.add_parser("pack")
    p_pack.add_argument("source")
    p_pack.add_argument("-o", "--out", required=True, help="pipe directory to create")
    p_pack.add_argument("--piece-size", type=int, default=piecepipe.DEFAULT_PIECE_SIZE)
    p_pack.add_argument("--label", default=None)
    p_pack.add_argument("--work-thread", default=None)
    _common(p_pack)

    for name in ("inspect", "verify"):
        p = sub.add_parser(name)
        p.add_argument("pipe")
        _common(p)

    p_unpack = sub.add_parser("unpack")
    p_unpack.add_argument("pipe")
    p_unpack.add_argument("-o", "--out", required=True)
    _common(p_unpack)

    args = parser.parse_args(argv)
    if not args.cmd:
        parser.print_help()
        return EXIT_USAGE

    if args.cmd == "pack":
        manifest = piecepipe.pack(
            args.source, args.out, piece_size=args.piece_size, label=args.label, work_thread_id=args.work_thread
        )
        _emit(
            manifest,
            args.json,
            "packed %s -> %s\n  pipe_id=%s pieces=%d piece_size=%d\n  source_sha256=%s\n  final_chain_hash=%s"
            % (
                args.source, args.out, manifest["pipe_id"], manifest["piece_count"], manifest["piece_size"],
                manifest["source"]["sha256"], manifest["final_chain_hash"],
            ),
        )
        return EXIT_OK

    if args.cmd == "inspect":
        info = piecepipe.inspect(args.pipe)
        text = "\n".join(
            [
                "pipe        %s" % info["pipe"],
                "pipe_id     %s" % info["pipe_id"],
                "created_at  %s" % info["created_at"],
                "chain       %s" % info["chain_algorithm"],
                "pieces      %d declared / %d on disk (piece_size=%d)"
                % (info["piece_count"], info["pieces_on_disk"], info["piece_size"]),
                "source      %s (%d bytes, sha256=%s)"
                % (info["source"]["name"], info["source"]["size"], info["source"]["sha256"]),
                "final_chain %s" % info["final_chain_hash"],
            ]
        )
        _emit(info, args.json, text)
        return EXIT_OK

    if args.cmd == "verify":
        report = piecepipe.verify(args.pipe)
        payload = report.as_dict()
        text = "VERIFY %s  %s  pieces=%d" % ("OK" if report.ok else "FAILED", args.pipe, report.piece_count)
        for failure in report.failures:
            text += "\n  %-22s %s%s" % (
                failure.code, failure.detail, "" if failure.index is None else " (piece %d)" % failure.index
            )
        _emit(payload, args.json, text)
        return EXIT_OK if report.ok else EXIT_FAIL

    result = piecepipe.unpack(args.pipe, args.out)
    if result["ok"]:
        _emit(result, args.json, "unpacked %s -> %s (%d bytes, sha256=%s)" % (args.pipe, result["written"], result["bytes"], result["sha256"]))
        return EXIT_OK
    text = "UNPACK REFUSED: verification failed, nothing written\n" + "\n".join(
        "  %-22s %s" % (f["code"], f["detail"]) for f in result["report"]["failures"]
    )
    _emit(result, args.json, text)
    return EXIT_FAIL


# ------------------------------------------------------------ threadlocker
def cmd_threadlocker(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-threadlocker", description="Canonical work threads. MODEL SESSION != WORK THREAD != EXECUTION CONTEXT != CANONICAL STATE.")
    sub = parser.add_subparsers(dest="cmd")

    p_init = sub.add_parser("init")
    p_init.add_argument("title")
    p_init.add_argument("--slug", default=None)
    _common(p_init)

    p_ms = sub.add_parser("attach-session")
    p_ms.add_argument("work_thread")
    p_ms.add_argument("--provider", required=True)
    p_ms.add_argument("--session-ref", default=None)
    p_ms.add_argument("--provider-thread-id", default=None)
    p_ms.add_argument("--thread-ref", default=None, help="path under <workspace>/threads")
    p_ms.add_argument("--model", default=None)
    p_ms.add_argument("--note", default=None)
    _common(p_ms)

    p_ec = sub.add_parser("attach-context")
    p_ec.add_argument("work_thread")
    p_ec.add_argument("--kind", required=True, choices=["shell", "ci", "device", "sandbox", "container", "other"])
    p_ec.add_argument("--host", default=None)
    p_ec.add_argument("--cwd", default=None)
    p_ec.add_argument("--note", default=None)
    _common(p_ec)

    p_state = sub.add_parser("set-state")
    p_state.add_argument("work_thread")
    p_state.add_argument("--fact", action="append", default=[], metavar="KEY=VALUE")
    p_state.add_argument("--artifact", action="append", default=[])
    p_state.add_argument("--source", action="append", default=[])
    p_state.add_argument("--evidence", default=None)
    _common(p_state)

    for name in ("show", "verify", "lock", "unlock"):
        p = sub.add_parser(name)
        p.add_argument("work_thread")
        _common(p)

    p_list = sub.add_parser("list")
    _common(p_list)

    p_verify_all = sub.add_parser("verify-all")
    _common(p_verify_all)

    args = parser.parse_args(argv)
    if not args.cmd:
        parser.print_help()
        return EXIT_USAGE
    ws = _ws(args)

    try:
        if args.cmd == "init":
            doc = threadlocker.init(ws, args.title, slug=args.slug)
            _emit(doc, args.json, "created %s  %s" % (doc["work_thread_id"], doc["title"]))
            return EXIT_OK
        if args.cmd == "attach-session":
            doc = threadlocker.attach_model_session(
                ws, args.work_thread, provider=args.provider, provider_session_ref=args.session_ref,
                provider_thread_id=args.provider_thread_id, thread_ref=args.thread_ref,
                model=args.model, note=args.note,
            )
            _emit(doc, args.json, "model sessions: %d" % len(doc["layers"]["model_sessions"]))
            return EXIT_OK
        if args.cmd == "attach-context":
            doc = threadlocker.attach_execution_context(
                ws, args.work_thread, kind=args.kind, host=args.host, cwd=args.cwd, note=args.note
            )
            _emit(doc, args.json, "execution contexts: %d" % len(doc["layers"]["execution_contexts"]))
            return EXIT_OK
        if args.cmd == "set-state":
            facts: Dict[str, Any] = {}
            for item in args.fact:
                if "=" not in item:
                    print("--fact expects KEY=VALUE, got %r" % item, file=sys.stderr)
                    return EXIT_USAGE
                key, _, value = item.partition("=")
                try:
                    facts[key] = json.loads(value)
                except ValueError:
                    facts[key] = value
            doc = threadlocker.set_state(
                ws, args.work_thread, facts=facts, artifacts=args.artifact, sources=args.source, evidence=args.evidence
            )
            state = doc["layers"]["canonical_state"]
            _emit(doc, args.json, "canonical state v%d  state_hash=%s" % (state["version"], doc["lock"]["state_hash"]))
            return EXIT_OK
        if args.cmd == "show":
            doc = threadlocker.load(ws, args.work_thread)
            _emit(doc, args.json)
            return EXIT_OK
        if args.cmd in ("lock", "unlock"):
            doc = getattr(threadlocker, args.cmd)(ws, args.work_thread)
            _emit(doc, args.json, "%s -> status=%s locked=%s" % (args.work_thread, doc["status"], doc["lock"]["locked"]))
            return EXIT_OK
        if args.cmd == "list":
            docs = threadlocker.list_all(ws)
            items = [
                {
                    "work_thread_id": d["work_thread_id"], "title": d["title"], "status": d["status"],
                    "model_sessions": len(d["layers"]["model_sessions"]),
                    "execution_contexts": len(d["layers"]["execution_contexts"]),
                    "state_version": d["layers"]["canonical_state"]["version"],
                }
                for d in docs
            ]
            _emit(items, args.json, "\n".join(
                "%s  %-8s ms=%d ec=%d v%d  %s" % (
                    i["work_thread_id"], i["status"], i["model_sessions"], i["execution_contexts"],
                    i["state_version"], i["title"]
                ) for i in items
            ) or "(no work threads)")
            return EXIT_OK
        if args.cmd == "verify-all":
            reports = [r.as_dict() for r in threadlocker.verify_all(ws)]
            ok = all(r["ok"] for r in reports)
            _emit(reports, args.json, "\n".join(
                "%s %s %s" % ("OK    " if r["ok"] else "FAILED", r["work_thread_id"], [f["code"] for f in r["failures"]])
                for r in reports
            ) or "(no work threads)")
            return EXIT_OK if ok else EXIT_FAIL

        report = threadlocker.verify(ws, args.work_thread)
        payload = report.as_dict()
        text = "VERIFY %s  %s" % ("OK" if report.ok else "FAILED", args.work_thread)
        for failure in report.failures:
            text += "\n  %-28s %s" % (failure["code"], failure["detail"])
        _emit(payload, args.json, text)
        return EXIT_OK if report.ok else EXIT_FAIL
    except (FileNotFoundError, PermissionError, ValueError) as exc:
        print("%s: %s" % (type(exc).__name__, exc), file=sys.stderr)
        return EXIT_FAIL


# ------------------------------------------------------------------ hermes
def cmd_hermes(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-hermes", description="Hermes CLI/MCP capability discovery. Never guesses.")
    sub = parser.add_subparsers(dest="cmd")
    p = sub.add_parser("discover")
    _common(p)
    args = parser.parse_args(argv or ["discover"])
    ws = _ws(args)
    report = discovery.discover_hermes()
    path = discovery.write_evidence(ws, report)
    text = "\n".join(
        ["hermes: %s" % report["status"], "  evidence: %s" % path, "  cli: %s" % (report["cli"]["bin"] or "not found")]
        + (["    subcommands: %s" % ", ".join(report["cli"]["subcommands"])] if report["cli"]["subcommands"] else [])
        + ["  mcp servers: %s" % ([s["name"] for s in report["mcp"]["servers"]] or "none")]
        + ["  probes:"]
        + ["    %-6s %-24s %s  %s" % (p["class"], p["probe"], "FOUND" if p["found"] else "-----", p["evidence"]) for p in report["probes"]]
    )
    _emit(report, args.json, text)
    return EXIT_OK if report["status"] == "PRESENT" else EXIT_FAIL


# ---------------------------------------------------------------- obsidian
def cmd_obsidian(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-obsidian", description="Obsidian vault discovery + controlled round-trip probe.")
    sub = parser.add_subparsers(dest="cmd")
    p_disc = sub.add_parser("discover")
    p_disc.add_argument("--root", action="append", default=[], help="additional candidate root")
    _common(p_disc)
    p_probe = sub.add_parser("probe")
    p_probe.add_argument("--vault", default=None, help="vault path (default: first discovered)")
    p_probe.add_argument("--root", action="append", default=[])
    p_probe.add_argument("--keep-probe", action="store_true")
    _common(p_probe)
    args = parser.parse_args(argv or ["discover"])
    ws = _ws(args)

    report = discovery.discover_obsidian(args.root)
    discovery.write_evidence(ws, report)

    if args.cmd == "discover":
        text = "\n".join(
            ["obsidian: %s" % report["status"]]
            + ["  vault: %s (%s)" % (v["vault"], v["confidence"]) for v in report["vaults"]]
            + ["  probes:"]
            + ["    %-16s %-46s %s" % (p["class"], p["probe"], p["evidence"]) for p in report["probes"]]
        )
        _emit(report, args.json, text)
        return EXIT_OK if report["status"] == "PRESENT" else EXIT_FAIL

    vault = args.vault or (report["vaults"][0]["vault"] if report["vaults"] else None)
    if not vault:
        payload = {
            "schema": discovery.SCHEMA,
            "subject": "obsidian-roundtrip",
            "status": "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND",
            "paths_scanned": report["paths_scanned"],
        }
        discovery.write_evidence(ws, payload)
        _emit(payload, args.json, "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND (%d candidate paths probed, none carried a .obsidian marker)" % len(report["paths_scanned"]))
        return EXIT_FAIL
    result = discovery.obsidian_roundtrip(vault, keep_probe=args.keep_probe)
    discovery.write_evidence(ws, result)
    text = "obsidian round trip: %s (%s)\n" % (result["status"], result["vault"]) + "\n".join(
        "  %-8s ok=%s %s" % (s["step"], s.get("ok"), s.get("sha256") or s.get("detail") or s.get("path", "")) for s in result["steps"]
    )
    _emit(result, args.json, text)
    return EXIT_OK if result["status"] == "VERIFIED" else EXIT_FAIL


# ------------------------------------------------------------------- index
def cmd_index(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-index", description="Generate machine-readable monorepo indexes.")
    sub = parser.add_subparsers(dest="cmd")
    p_build = sub.add_parser("build")
    _common(p_build)
    p_show = sub.add_parser("show")
    p_show.add_argument("name", choices=list(indexer.INDEXES) + ["manifest"])
    _common(p_show)
    args = parser.parse_args(argv or ["build"])
    ws = _ws(args)

    if args.cmd == "show":
        name = "index" if args.name == "manifest" else args.name
        doc = read_json(ws.path("index", "%s.json" % name))
        if doc is None:
            print("index not generated: run `pla-index build`", file=sys.stderr)
            return EXIT_FAIL
        _emit(doc, True)
        return EXIT_OK

    manifest = indexer.build(ws)
    text = "\n".join(
        ["indexes written to %s" % ws.path("index")]
        + ["  %-14s %5d  %s" % (i["index"], i["count"], i["sha256"][:12]) for i in manifest["indexes"]]
    )
    if manifest["schema_errors"]:
        text += "\n  SCHEMA ERRORS: %d" % len(manifest["schema_errors"])
    _emit(manifest, args.json, text)
    return EXIT_FAIL if manifest["schema_errors"] else EXIT_OK


# ------------------------------------------------------------------ status
def cmd_status(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(prog="pla-status", description="Platformula system status. Nothing is reported present without a probe.")
    _common(parser)
    parser.add_argument("--no-probe", action="store_true", help="skip live capability probes")
    parser.add_argument("--save", action="store_true", help="write the report to <workspace>/evidence/status.json")
    args = parser.parse_args(argv)
    ws = _ws(args)
    report = status_mod.collect(ws, probe=not args.no_probe)
    if args.save:
        write_json(ws.path("evidence", "status.json"), report)
    _emit(report, args.json, status_mod.render(report))
    return EXIT_OK


TOOLS = {
    "ingest-ai": cmd_ingest,
    "sources": cmd_sources,
    "piecepipe": cmd_piecepipe,
    "threadlocker": cmd_threadlocker,
    "hermes": cmd_hermes,
    "obsidian": cmd_obsidian,
    "index": cmd_index,
    "status": cmd_status,
}


def main(tool: str, argv: Optional[List[str]] = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    handler = TOOLS.get(tool)
    if handler is None:
        print("unknown tool %r; known: %s" % (tool, ", ".join(sorted(TOOLS))), file=sys.stderr)
        return EXIT_USAGE
    return handler(argv)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: python -m platformula.cli <%s> [args]" % "|".join(sorted(TOOLS)), file=sys.stderr)
        raise SystemExit(EXIT_USAGE)
    raise SystemExit(main(sys.argv[1], sys.argv[2:]))
