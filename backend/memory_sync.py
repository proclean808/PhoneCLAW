"""
PlatFormula.ONE — skills-memory sync against a replicated folder.

The memory lives in an ordinary directory of Markdown files. Whatever
replicates that directory — Google Drive Desktop on a laptop, Syncthing or
rclone on the phone, or git — is the transport, and this code never talks to
it. That is the whole design: no OAuth token, no API client, no vendor SDK,
and no scope broad enough to read the rest of your Drive.

What that buys in simplicity it costs in one place: a background sync client
is writing to the same directory we are, so this module has to be careful in
ways an API client would not.

- **Writes are atomic.** Content goes to a temp file in the same directory and
  is then renamed over the target. A sync client watching the folder never
  sees, and never uploads, a half-written skill.
- **Conflict copies are detected, never parsed.** When two devices edit the
  same file, Drive Desktop and Syncthing do not merge — they leave a second
  file alongside the original ("deploy-checklist (1).md",
  "...sync-conflict-20260802...md"). Treating those as skills would silently
  fork memory under a garbage slug, so they are recognised, excluded, and
  reported for a human to resolve.
- **Nothing is deleted.** A skill that vanishes from the folder is not treated
  as a deletion, because "absent" and "not synced yet" look identical from
  here and Drive has lost files before.
"""

from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol

from skills import (
    Skill, from_markdown, to_markdown, path_for, slug_from_path, SKILL_FILENAME,
)


@dataclass
class RemoteFile:
    name: str
    file_id: str
    modified_time: str = ""


class SyncRemote(Protocol):
    """Anything that can list, read and write named text files can back the
    memory. Kept narrow so the engine stays testable and transport-agnostic."""

    name: str

    async def list_files(self) -> List[RemoteFile]: ...
    async def read_file(self, file: RemoteFile) -> str: ...
    async def write_file(self, filename: str, content: str,
                         file: Optional[RemoteFile]) -> RemoteFile: ...


# ---------------------------------------------------------------------------
# Conflict-copy detection
# ---------------------------------------------------------------------------

# Naming used by the common replicators when they refuse to merge:
#   Drive Desktop : "notes (1).md"
#   Dropbox       : "notes (Bob's conflicted copy 2026-08-02).md"
#   Syncthing     : "notes.sync-conflict-20260802-114500-ABCDEFG.md"
#   OneDrive      : "notes-DESKTOP-ABC123.md" is ambiguous and NOT matched —
#                   too easy to hit a legitimate filename.
_CONFLICT_PATTERNS = [
    re.compile(r"\s\(\d+\)\.md$", re.I),
    re.compile(r"conflicted copy", re.I),
    re.compile(r"\.sync-conflict-\d", re.I),
    re.compile(r"\(case[- ]conflict\)", re.I),
]


def is_conflict_copy(filename: str) -> bool:
    return any(p.search(filename or "") for p in _CONFLICT_PATTERNS)


# ---------------------------------------------------------------------------
# Where the folder lives
# ---------------------------------------------------------------------------

# Checked in order, first hit wins. These are the default locations the
# desktop and Android replicators use; an explicit PF1_MEMORY_LOCAL_DIR always
# takes precedence over the lot.
_SYNC_ROOT_CANDIDATES = [
    # Google Drive Desktop, macOS (the CloudStorage path is a glob)
    "~/Library/CloudStorage",
    # Google Drive Desktop, older macOS / Windows-style mount under WSL
    "~/Google Drive",
    "~/GoogleDrive",
    # Termux with shared storage set up (termux-setup-storage)
    "~/storage/shared",
    # Syncthing / rclone defaults people actually use
    "~/Sync",
    "~/Dropbox",
]

MEMORY_SUBDIR = "PlatFormula Memory"


def detect_sync_roots() -> List[str]:
    """Report replicated folders that appear to exist on this machine.

    Purely advisory — surfaced by /api/memory/status so the owner can see
    which path to configure, rather than guessing. Nothing is auto-selected:
    silently writing memory into a folder the user did not choose would be
    worse than making them set one variable.
    """
    found: List[str] = []
    for candidate in _SYNC_ROOT_CANDIDATES:
        base = Path(candidate).expanduser()
        if candidate.endswith("CloudStorage"):
            if base.is_dir():
                for child in sorted(base.glob("GoogleDrive-*")):
                    my_drive = child / "My Drive"
                    found.append(str(my_drive if my_drive.is_dir() else child))
            continue
        if base.is_dir():
            found.append(str(base))
    return found


def resolve_memory_dir() -> Path:
    """The configured memory directory, defaulting to backend/data/memory.

    The default is intentionally *not* a synced folder: memory that works
    offline out of the box is better than memory that half-works because it
    guessed at a cloud path.
    """
    explicit = os.environ.get("PF1_MEMORY_LOCAL_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return Path(__file__).parent / "data" / "memory"


# ---------------------------------------------------------------------------
# Local folder remote
# ---------------------------------------------------------------------------

class LocalFolderRemote:
    """A directory of .md files, safe to share with a background sync client."""

    def __init__(self, directory: str | os.PathLike):
        self.directory = Path(directory).expanduser()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.name = f"folder:{self.directory}"
        self.conflict_files: List[str] = []

    async def list_files(self) -> List[RemoteFile]:
        """Both layouts: `<name>/SKILL.md` (the standard) and `<name>.md`
        (flat, what this project wrote before adopting it, and what a person
        creating a file by hand often produces).

        When a skill exists in both, the standard layout wins — otherwise
        migrating would resurrect the stale flat copy on the next sync.
        """
        self.conflict_files = []
        by_slug: Dict[str, RemoteFile] = {}

        def consider(path: Path, rel: str, *, preferred: bool) -> None:
            if is_conflict_copy(path.name) or is_conflict_copy(rel):
                self.conflict_files.append(rel)   # reported, never parsed
                return
            if any(part.startswith(".") for part in Path(rel).parts):
                return  # temp files and editor droppings
            slug = slug_from_path(rel)
            if slug in by_slug and not preferred:
                return
            by_slug[slug] = RemoteFile(name=rel, file_id=str(path),
                                       modified_time=str(path.stat().st_mtime))

        for path in sorted(self.directory.glob(f"*/{SKILL_FILENAME}")):
            consider(path, f"{path.parent.name}/{path.name}", preferred=True)
        for path in sorted(self.directory.glob("*.md")):
            consider(path, path.name, preferred=False)

        return [by_slug[s] for s in sorted(by_slug)]

    async def read_file(self, file: RemoteFile) -> str:
        return Path(file.file_id).read_text(encoding="utf-8")

    async def write_file(self, filename: str, content: str,
                         file: Optional[RemoteFile]) -> RemoteFile:
        # An existing file is updated where it already lives, so a legacy flat
        # `<name>.md` keeps working instead of being silently duplicated into
        # the folder layout. New skills are written at `filename`, which is the
        # standard `<name>/SKILL.md`.
        target = Path(file.file_id) if file else self.directory / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        # Write-then-rename, into the target's own directory so the rename is
        # atomic on one filesystem. A sync client can only ever observe the
        # old file or the complete new one — never a truncated skill.
        fd, tmp_name = tempfile.mkstemp(
            dir=str(target.parent), prefix=".pf1-tmp-", suffix=".md")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(content)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_name, target)
        except BaseException:
            Path(tmp_name).unlink(missing_ok=True)
            raise
        return RemoteFile(name=target.name, file_id=str(target),
                          modified_time=str(target.stat().st_mtime))


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------

@dataclass
class SyncAction:
    slug: str
    action: str      # pushed | pulled | created_local | created_remote | conflict | unchanged
    detail: str = ""
    local_revision: Optional[int] = None
    remote_revision: Optional[int] = None


@dataclass
class SyncReport:
    remote: str
    dry_run: bool = False
    actions: List[SyncAction] = field(default_factory=list)
    errors: List[str] = field(default_factory=list)
    # Conflict copies left behind by the replicator, for a human to resolve.
    conflict_files: List[str] = field(default_factory=list)

    @property
    def conflicts(self) -> List[SyncAction]:
        return [a for a in self.actions if a.action == "conflict"]

    def summary(self) -> str:
        counts: Dict[str, int] = {}
        for a in self.actions:
            counts[a.action] = counts.get(a.action, 0) + 1
        if not counts:
            return "nothing to sync"
        return ", ".join(f"{v} {k}" for k, v in sorted(counts.items()))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "remote": self.remote,
            "dry_run": self.dry_run,
            "summary": self.summary(),
            "conflicts": len(self.conflicts),
            "conflict_files": self.conflict_files,
            "errors": self.errors,
            "actions": [
                {"slug": a.slug, "action": a.action, "detail": a.detail,
                 "local_revision": a.local_revision, "remote_revision": a.remote_revision}
                for a in self.actions
            ],
        }


ConflictPolicy = str  # "manual" | "prefer_local" | "prefer_remote"


async def sync_skills(
    remote: SyncRemote,
    local_skills: List[Skill],
    *,
    conflict_policy: ConflictPolicy = "manual",
    dry_run: bool = False,
) -> tuple[SyncReport, List[Skill]]:
    """Reconcile local skills against the shared folder.

    Returns the report and the skills the caller should persist locally. The
    engine does no database work, which keeps it pure enough to test
    exhaustively against a temp directory.
    """
    report = SyncReport(remote=getattr(remote, "name", "remote"), dry_run=dry_run)
    to_persist: List[Skill] = []

    remote_files = await remote.list_files()
    report.conflict_files = list(getattr(remote, "conflict_files", []))

    remote_by_slug: Dict[str, tuple[RemoteFile, Skill]] = {}
    for rf in remote_files:
        try:
            text = await remote.read_file(rf)
        except Exception as e:  # one unreadable file must not sink the run
            report.errors.append(f"could not read {rf.name}: {type(e).__name__}: {e}")
            continue
        parsed = from_markdown(text, fallback_slug=slug_from_path(rf.name))
        remote_by_slug[parsed.slug] = (rf, parsed)

    local_by_slug = {s.slug: s for s in local_skills}

    for slug in sorted(set(local_by_slug) | set(remote_by_slug)):
        local = local_by_slug.get(slug)
        pair = remote_by_slug.get(slug)

        if local and not pair:
            # Absent from the folder means "not there yet", never "deleted" —
            # a partially-synced folder must not be able to erase memory.
            if not dry_run:
                await remote.write_file(path_for(local), to_markdown(local), None)
            report.actions.append(SyncAction(slug, "created_remote",
                                             "not present in the shared folder",
                                             local.revision, None))
            continue

        if pair and not local:
            rf, rskill = pair
            to_persist.append(rskill)
            report.actions.append(SyncAction(slug, "created_local",
                                             f"new from {rskill.source_agent}",
                                             None, rskill.revision))
            continue

        assert local is not None and pair is not None
        rf, rskill = pair

        if local.checksum == rskill.checksum:
            report.actions.append(SyncAction(slug, "unchanged", "identical content",
                                             local.revision, rskill.revision))
            continue

        if local.revision > rskill.revision:
            if not dry_run:
                await remote.write_file(path_for(local), to_markdown(local), rf)
            report.actions.append(SyncAction(slug, "pushed", "local is ahead",
                                             local.revision, rskill.revision))
            continue

        if rskill.revision > local.revision:
            # Keep local identity so the record does not fork just because
            # another tool rewrote the file.
            rskill.id = local.id
            rskill.created_at = local.created_at
            to_persist.append(rskill)
            report.actions.append(SyncAction(slug, "pulled",
                                             f"shared folder is ahead ({rskill.source_agent})",
                                             local.revision, rskill.revision))
            continue

        # Same revision, different content — a genuine divergence.
        if conflict_policy == "prefer_local":
            winner = local.model_copy(deep=True)
            winner.revision = max(local.revision, rskill.revision) + 1
            if not dry_run:
                await remote.write_file(path_for(winner), to_markdown(winner), rf)
                to_persist.append(winner)
            report.actions.append(SyncAction(slug, "pushed", "conflict resolved: prefer_local",
                                             local.revision, rskill.revision))
        elif conflict_policy == "prefer_remote":
            rskill.id = local.id
            rskill.created_at = local.created_at
            rskill.revision = max(local.revision, rskill.revision) + 1
            to_persist.append(rskill)
            report.actions.append(SyncAction(slug, "pulled", "conflict resolved: prefer_remote",
                                             local.revision, rskill.revision))
        else:
            report.actions.append(SyncAction(
                slug, "conflict",
                f"both sides changed at revision {local.revision}; neither was modified",
                local.revision, rskill.revision,
            ))

    return report, to_persist


def build_remote(directory: str = "") -> LocalFolderRemote:
    """The only remote there is. `directory` overrides the configured path,
    which is what the API's `remote` field carries."""
    return LocalFolderRemote(directory.strip() or resolve_memory_dir())
