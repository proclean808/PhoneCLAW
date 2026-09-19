"""Monorepo indexes + pla-status smoke, driven through the real CLIs."""

from __future__ import annotations

import json
import os
import subprocess
import sys

from .base import BIN, REPO, WorkspaceCase

from platformula import harvest, indexer, ingest, piecepipe, status as status_mod, threadlocker as tl
from platformula.schema import load_schema, validate
from platformula.util import read_json


class TestIndex(WorkspaceCase):
    def populate(self):
        self.stage_fixtures()
        ingest.run(self.ws)
        harvest.run(self.ws)
        source = os.path.join(self.tmp, "payload.bin")
        with open(source, "wb") as fh:
            fh.write(b"platformula" * 300)
        piecepipe.pack(source, os.path.join(self.ws.path("piecepipe"), "pipe-index"), piece_size=512)
        wt = tl.init(self.ws, "index fixture")["work_thread_id"]
        tl.set_state(self.ws, wt, facts={"indexed": True})
        status_mod.collect(self.ws, probe=True)  # writes evidence/*.json

    def test_all_nine_indexes_generate_and_validate(self):
        self.populate()
        manifest = indexer.build(self.ws)
        self.assertEqual(manifest["schema_errors"], [])
        names = [i["index"] for i in manifest["indexes"]]
        self.assertEqual(
            sorted(names),
            sorted(["projects", "threads", "sources", "artifacts", "donors",
                    "capabilities", "storage", "builds", "evidence"]),
        )
        schema = load_schema(indexer.index_schema_path())
        for entry in manifest["indexes"]:
            doc = read_json(os.path.join(self.ws.root, entry["path"]))
            with self.subTest(index=entry["index"]):
                self.assertEqual(validate(doc, schema), [])
                self.assertEqual(doc["count"], len(doc["items"]))
                self.assertEqual(doc["count"], entry["count"])
                for item in doc["items"]:
                    self.assertTrue(item.get("id"), "%s item without id" % entry["index"])

    def test_index_contents_are_populated(self):
        self.populate()
        indexer.build(self.ws)
        counts = {
            i["index"]: i["count"] for i in read_json(self.ws.path("index", "index.json"))["indexes"]
        }
        self.assertEqual(counts["threads"], 5)
        self.assertGreater(counts["sources"], 0)
        self.assertGreater(counts["artifacts"], 0)
        self.assertEqual(counts["donors"], 4)
        self.assertGreater(counts["capabilities"], 0)
        self.assertGreater(counts["storage"], 0)
        self.assertGreater(counts["builds"], 0)
        self.assertGreater(counts["evidence"], 0)
        self.assertGreater(counts["projects"], 0)

        donors = read_json(self.ws.path("index", "donors.json"))["items"]
        for donor in donors:
            self.assertTrue(donor["original_verified_unchanged"])
        sources = read_json(self.ws.path("index", "sources.json"))["items"]
        self.assertTrue(any(s["discovery_count"] > 1 for s in sources))
        builds = read_json(self.ws.path("index", "builds.json"))["items"]
        self.assertTrue(any(b["kind"] == "piecepipe" for b in builds))


class TestStatus(WorkspaceCase):
    def test_status_reports_every_required_section(self):
        report = status_mod.collect(self.ws, probe=True)
        for key in (
            "repo", "workspace", "hermes", "ollama", "ai_exporter", "obsidian",
            "piecepipe", "threadlocker", "counts", "storage_adapters", "indexes", "sideclaw",
        ):
            self.assertIn(key, report)
        self.assertTrue(report["repo"]["is_git"])
        self.assertIn("threads", report["counts"])
        self.assertIn("sources", report["counts"])
        self.assertIn("citations", report["counts"])
        self.assertTrue(report["storage_adapters"])
        for adapter in report["storage_adapters"]:
            self.assertIn("runtime_status", adapter)

    def test_status_never_claims_an_unprobed_capability(self):
        report = status_mod.collect(self.ws, probe=False)
        for key in ("hermes", "ollama", "ai_exporter", "obsidian"):
            self.assertEqual(report[key]["status"], "NOT_PROBED")
        self.assertEqual(len(report["blockers"]), 4)

    def test_render_is_plain_text(self):
        text = status_mod.render(status_mod.collect(self.ws, probe=True))
        for needle in ("PLATFORMULA STATUS", "Hermes", "Ollama", "AI Exporter", "Obsidian",
                       "PiecePipe", "ThreadLocker", "storage adapters", "threads", "sources"):
            self.assertIn(needle, text)


class TestCliSmoke(WorkspaceCase):
    def run_cli(self, name, *args, expect=0):
        env = dict(os.environ)
        env["PLATFORMULA_HOME"] = self.ws.root
        proc = subprocess.run(
            [sys.executable, os.path.join(BIN, name)] + list(args),
            capture_output=True, text=True, env=env, cwd=REPO, timeout=120,
        )
        self.assertEqual(
            proc.returncode, expect,
            "%s %s -> %d\nstdout:\n%s\nstderr:\n%s" % (name, args, proc.returncode, proc.stdout, proc.stderr),
        )
        return proc

    def test_end_to_end_cli_pipeline(self):
        self.stage_fixtures()
        out = self.run_cli("pla-ingest-ai", "--json").stdout
        payload = json.loads(out)
        self.assertEqual(payload["inputs_ingested"], 4)
        self.assertEqual(payload["thread_count"], 5)

        harvested = json.loads(self.run_cli("pla-sources", "harvest", "--json").stdout)
        self.assertGreater(harvested["sources"], 0)

        source = os.path.join(self.tmp, "cli-payload.bin")
        with open(source, "wb") as fh:
            fh.write(os.urandom(4096))
        pipe = os.path.join(self.ws.path("piecepipe"), "cli-pipe")
        self.run_cli("pla-piecepipe", "pack", source, "-o", pipe, "--piece-size", "1000")
        self.run_cli("pla-piecepipe", "inspect", pipe)
        self.run_cli("pla-piecepipe", "verify", pipe)
        restored = os.path.join(self.tmp, "cli-restored.bin")
        self.run_cli("pla-piecepipe", "unpack", pipe, "-o", restored)
        with open(source, "rb") as a, open(restored, "rb") as b:
            self.assertEqual(a.read(), b.read())

        # corrupted pipe: verify and unpack must both exit 1
        target = os.path.join(pipe, "pieces", "000001.piece")
        with open(target, "r+b") as fh:
            fh.write(b"\xff\xff")
        self.run_cli("pla-piecepipe", "verify", pipe, expect=1)
        self.run_cli("pla-piecepipe", "unpack", pipe, "-o", restored + ".2", expect=1)
        self.assertFalse(os.path.exists(restored + ".2"))

        wt = json.loads(self.run_cli("pla-threadlocker", "init", "cli work thread", "--json").stdout)
        wt_id = wt["work_thread_id"]
        self.run_cli("pla-threadlocker", "attach-session", wt_id, "--provider", "openai", "--session-ref", "s1")
        self.run_cli("pla-threadlocker", "attach-context", wt_id, "--kind", "shell")
        self.run_cli("pla-threadlocker", "set-state", wt_id, "--fact", "cli=true")
        self.run_cli("pla-threadlocker", "verify", wt_id)

        index = json.loads(self.run_cli("pla-index", "build", "--json").stdout)
        self.assertEqual(index["schema_errors"], [])

        status_text = self.run_cli("pla-status").stdout
        self.assertIn("PLATFORMULA STATUS", status_text)
        status_json = json.loads(self.run_cli("pla-status", "--json", "--save").stdout)
        self.assertEqual(status_json["counts"]["threads"], 5)
        self.assertTrue(os.path.isfile(self.ws.path("evidence", "status.json")))

    def test_discovery_clis_exit_nonzero_when_blocked(self):
        # Hermes may legitimately be present on some hosts: assert the contract
        # (exit code agrees with the reported status), not a fixed verdict.
        env = dict(os.environ, PLATFORMULA_HOME=self.ws.root)
        proc = subprocess.run(
            [sys.executable, os.path.join(BIN, "pla-hermes"), "discover", "--json"],
            capture_output=True, text=True, env=env, cwd=REPO, timeout=120,
        )
        hermes = json.loads(proc.stdout)
        self.assertEqual(proc.returncode, 0 if hermes["status"] == "PRESENT" else 1)
        self.assertIn(hermes["status"], ("PRESENT", "BLOCKED_HERMES_NOT_FOUND"))
        obsidian = self.run_cli("pla-obsidian", "discover", "--json", expect=1).stdout
        self.assertIn("BLOCKED_OBSIDIAN_VAULT_NOT_FOUND", obsidian)
        probe = self.run_cli("pla-obsidian", "probe", "--json", expect=1).stdout
        self.assertIn("BLOCKED_OBSIDIAN_VAULT_NOT_FOUND", probe)
