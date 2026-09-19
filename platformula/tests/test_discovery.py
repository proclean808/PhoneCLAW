"""Hermes / Obsidian / Ollama / AI-Exporter discovery.

These tests assert the *reporting contract*, not the presence of any tool:
a probe must record evidence, and absence must surface as BLOCKED_*.
"""

from __future__ import annotations

import os

from .base import WorkspaceCase

from platformula import discovery


class TestHermesDiscovery(WorkspaceCase):
    def test_report_shape_and_evidence(self):
        report = discovery.discover_hermes()
        self.assertEqual(report["subject"], "hermes")
        self.assertIn(report["status"], ("PRESENT", "BLOCKED_HERMES_NOT_FOUND"))
        classes = {p["class"] for p in report["probes"]}
        self.assertEqual(classes, {"env", "bin", "path"})
        for probe in report["probes"]:
            self.assertTrue(probe["evidence"], probe)
        self.assertIn("cli", report)
        self.assertIn("mcp", report)
        self.assertEqual(report["status"] == "PRESENT", report["cli"]["found"] or report["mcp"]["found"])

    def test_evidence_is_written_to_workspace(self):
        report = discovery.discover_hermes()
        path = discovery.write_evidence(self.ws, report)
        self.assertTrue(os.path.isfile(path))
        self.assertTrue(path.endswith("hermes-discovery.json"))

    def test_mcp_config_with_hermes_server_is_detected(self):
        cfg = os.path.join(self.tmp, "mcp.json")
        with open(cfg, "w", encoding="utf-8") as fh:
            fh.write('{"mcpServers": {"hermes-local": {"command": "hermes", "args": ["mcp"]}}}')
        original = list(discovery.MCP_CONFIGS)
        try:
            discovery.MCP_CONFIGS = [cfg]
            report = discovery.discover_hermes()
            self.assertTrue(report["mcp"]["found"])
            self.assertEqual(report["mcp"]["servers"][0]["name"], "hermes-local")
            self.assertEqual(report["status"], "PRESENT")
        finally:
            discovery.MCP_CONFIGS = original

    def test_subcommand_parser(self):
        help_text = "usage: hermes\n\nCommands:\n  note     write a note\n  vault    show vault\n\nOptions:\n  -h\n"
        self.assertEqual(discovery._parse_subcommands(help_text), ["note", "vault"])


class TestObsidianDiscovery(WorkspaceCase):
    def test_blocked_when_no_vault_marker(self):
        report = discovery.discover_obsidian(extra_roots=[self.tmp])
        self.assertEqual(report["status"], "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND")
        self.assertEqual(report["vaults"], [])
        self.assertTrue(report["paths_scanned"])
        self.assertTrue(any(p["class"] == "vault-candidate" for p in report["probes"]))

    def test_roundtrip_refuses_a_non_vault(self):
        result = discovery.obsidian_roundtrip(self.tmp)
        self.assertEqual(result["status"], "BLOCKED_OBSIDIAN_VAULT_NOT_FOUND")

    def make_vault(self) -> str:
        vault = os.path.join(self.tmp, "TestVault")
        os.makedirs(os.path.join(vault, ".obsidian"))
        with open(os.path.join(vault, ".obsidian", "app.json"), "w", encoding="utf-8") as fh:
            fh.write("{}")
        return vault

    def test_marker_directory_is_discovered(self):
        vault = self.make_vault()
        report = discovery.discover_obsidian(extra_roots=[vault])
        self.assertEqual(report["status"], "PRESENT")
        self.assertEqual(report["vaults"][0]["vault"], vault)
        self.assertEqual(report["vaults"][0]["confidence"], "high")

    def test_nested_vault_under_a_container_dir(self):
        self.make_vault()
        report = discovery.discover_obsidian(extra_roots=[self.tmp])
        self.assertEqual(report["status"], "PRESENT")

    def test_controlled_roundtrip_write_read_reread_hash(self):
        vault = self.make_vault()
        result = discovery.obsidian_roundtrip(vault)
        self.assertEqual(result["status"], "VERIFIED")
        steps = {s["step"]: s for s in result["steps"]}
        self.assertEqual(set(steps), {"write", "read", "reread", "cleanup"})
        self.assertEqual(steps["write"]["sha256"], steps["read"]["sha256"])
        self.assertEqual(steps["read"]["sha256"], steps["reread"]["sha256"])
        self.assertEqual(steps["write"]["sha256"], result["expected_sha256"])
        self.assertFalse(os.path.exists(steps["write"]["path"]), "probe note must be cleaned up")
        # nothing was written outside _platformula/
        self.assertEqual(
            sorted(n for n in os.listdir(vault) if not n.startswith(".")), ["_platformula"]
        )

    def test_roundtrip_keep_probe_leaves_the_note(self):
        vault = self.make_vault()
        result = discovery.obsidian_roundtrip(vault, keep_probe=True)
        self.assertEqual(result["status"], "VERIFIED")
        note = [s for s in result["steps"] if s["step"] == "write"][0]["path"]
        self.assertTrue(os.path.isfile(note))


class TestOtherDiscovery(WorkspaceCase):
    def test_ollama_reports_honestly(self):
        report = discovery.discover_ollama()
        self.assertIn(report["status"], ("PRESENT", "BLOCKED_OLLAMA_NOT_FOUND"))
        self.assertEqual(report["status"] == "PRESENT", bool(report["bin"]) or report["endpoint_reachable"])

    def test_ai_exporter_status_tracks_drops(self):
        empty = discovery.discover_ai_exporter(self.ws)
        self.assertIn(empty["status"], ("PRESENT", "BLOCKED_AI_EXPORTER_NOT_FOUND"))
        self.stage_fixtures(["transcript.md"])
        with_drop = discovery.discover_ai_exporter(self.ws)
        self.assertIn(with_drop["status"], ("PRESENT", "UNVERIFIED_EXPORTS_PRESENT"))
        self.assertEqual(with_drop["drop_count"], 1)
