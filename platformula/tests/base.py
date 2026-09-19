"""Shared test scaffolding: isolated workspace per test, repo paths."""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest

SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if SRC not in sys.path:
    sys.path.insert(0, SRC)

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
FIXTURES = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "fixtures"))
BIN = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "bin"))


class WorkspaceCase(unittest.TestCase):
    """Each test gets a throwaway PLATFORMULA_HOME; the real one is untouched."""

    def setUp(self) -> None:
        from platformula.config import Workspace

        self.tmp = tempfile.mkdtemp(prefix="pla-test-")
        self._prev_env = os.environ.get("PLATFORMULA_HOME")
        os.environ["PLATFORMULA_HOME"] = os.path.join(self.tmp, "Platformula")
        self.ws = Workspace.resolve().ensure()

    def tearDown(self) -> None:
        if self._prev_env is None:
            os.environ.pop("PLATFORMULA_HOME", None)
        else:
            os.environ["PLATFORMULA_HOME"] = self._prev_env
        shutil.rmtree(self.tmp, ignore_errors=True)

    def stage_fixtures(self, names=None) -> str:
        incoming = self.ws.path("incoming")
        for name in names or sorted(os.listdir(FIXTURES)):
            shutil.copy2(os.path.join(FIXTURES, name), os.path.join(incoming, name))
        return incoming
