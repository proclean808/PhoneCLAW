"""Static validation: everything compiles, every contract JSON parses."""

from __future__ import annotations

import glob
import json
import os
import py_compile
import unittest

from .base import BIN, REPO, SRC


class TestStatic(unittest.TestCase):
    def test_all_modules_compile(self):
        files = glob.glob(os.path.join(SRC, "platformula", "*.py"))
        files += glob.glob(os.path.join(os.path.dirname(__file__), "*.py"))
        self.assertTrue(files)
        for path in files:
            with self.subTest(path=path):
                py_compile.compile(path, doraise=True)

    def test_bin_entrypoints_compile_and_are_executable(self):
        entries = sorted(glob.glob(os.path.join(BIN, "pla-*")))
        self.assertEqual(len(entries), 8, "expected 8 pla-* entry points, got %s" % entries)
        for path in entries:
            with self.subTest(path=path):
                self.assertTrue(os.access(path, os.X_OK), "%s is not executable" % path)
                py_compile.compile(path, doraise=True)

    def test_contract_json_parses(self):
        patterns = [
            os.path.join(REPO, "protocols", "**", "*.json"),
            os.path.join(REPO, "registry", "**", "*.json"),
            os.path.join(REPO, "threadlocker", "*.json"),
        ]
        found = 0
        for pattern in patterns:
            for path in glob.glob(pattern, recursive=True):
                found += 1
                with self.subTest(path=path), open(path, encoding="utf-8") as fh:
                    json.load(fh)
        self.assertGreaterEqual(found, 6)

    def test_contract_docs_present(self):
        for rel in (
            "protocols/piecepipe/PIECEPIPE.md",
            "threadlocker/THREADLOCKER.md",
            "runtime/hermes/HERMES.md",
            "knowledge/obsidian/OBSIDIAN.md",
            "sideclaw/SIDECLAW.md",
        ):
            with self.subTest(rel=rel):
                self.assertTrue(os.path.isfile(os.path.join(REPO, rel)), rel)
