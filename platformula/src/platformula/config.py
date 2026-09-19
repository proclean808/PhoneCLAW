"""Workspace resolution for Platformula.

Canonical workspace is ~/Platformula. It is overridable with PLATFORMULA_HOME
so that tests and non-home deployments never touch the operator's real data.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Dict, List

from .util import ensure_dir

ENV_HOME = "PLATFORMULA_HOME"
DEFAULT_HOME = "~/Platformula"

# Every directory the runtime owns. Created on demand, never cleaned.
SUBDIRS: Dict[str, str] = {
    "exports": "exports",
    "incoming": "exports/incoming",
    "ingest_state": "exports/state",
    "threads": "threads",
    "sources": "sources",
    "artifacts": "artifacts",
    "piecepipe": "piecepipe",
    "threadlocker": "threadlocker",
    "index": "index",
    "evidence": "evidence",
    "builds": "builds",
    "projects": "projects",
    "donors": "donors",
    "state": "state",
}


@dataclass(frozen=True)
class Workspace:
    root: str

    @classmethod
    def resolve(cls, root: str = None) -> "Workspace":
        raw = root or os.environ.get(ENV_HOME) or DEFAULT_HOME
        return cls(os.path.abspath(os.path.expanduser(raw)))

    def path(self, key: str, *parts: str) -> str:
        if key not in SUBDIRS:
            raise KeyError("unknown workspace area: %s" % key)
        return os.path.join(self.root, SUBDIRS[key], *parts)

    def exists(self) -> bool:
        return os.path.isdir(self.root)

    def ensure(self) -> "Workspace":
        ensure_dir(self.root)
        for rel in SUBDIRS.values():
            ensure_dir(os.path.join(self.root, rel))
        return self

    def missing(self) -> List[str]:
        out = []
        for key, rel in sorted(SUBDIRS.items()):
            if not os.path.isdir(os.path.join(self.root, rel)):
                out.append(rel)
        return out

    # Well-known files -------------------------------------------------
    @property
    def ingest_manifest(self) -> str:
        return self.path("ingest_state", "ingest-manifest.jsonl")

    @property
    def urls_jsonl(self) -> str:
        return self.path("sources", "urls.jsonl")

    @property
    def citations_jsonl(self) -> str:
        return self.path("sources", "citations.jsonl")

    @property
    def sources_jsonl(self) -> str:
        return self.path("sources", "sources.jsonl")


def repo_root() -> str:
    """Directory of the checked-out Platformula repository (source of contracts)."""
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.abspath(os.path.join(here, "..", "..", ".."))


def contract_dir(*parts: str) -> str:
    return os.path.join(repo_root(), *parts)
