"""
PlatFormula.ONE — skills-memory sync.

Keeps the local skills store and a shared folder in agreement, so the same
memory is readable by this assistant, by other agents, and by a human with a
text editor.

The remote is an interface with two implementations:

- `LocalFolderRemote` — a directory. Useful on its own (a synced folder, a git
  checkout) and it makes the whole engine testable without credentials.
- `GoogleDriveRemote` — Drive v3 over REST. A plain, visible folder rather
  than the hidden appDataFolder, precisely because the goal is a source of
  truth other tools can reach.

**Conflicts are never resolved by guessing.** If both sides changed the same
skill at the same revision, the engine records the conflict and touches
neither side. Silently picking a winner is how a memory system quietly loses
the thing you cared about; the default is to surface it and let the owner
decide. `prefer_local` / `prefer_remote` are available when the owner has
actually made that call.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol

import httpx

from skills import Skill, from_markdown, to_markdown, filename_for, slug_from_filename

DRIVE_API = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"

# Drive's folder mime; a "folder" is just a file with this type.
FOLDER_MIME = "application/vnd.google-apps.folder"
MARKDOWN_MIME = "text/markdown"


@dataclass
class RemoteFile:
    name: str
    file_id: str
    modified_time: str = ""


class SyncRemote(Protocol):
    """The narrow surface the engine needs. Anything that can list, read,
    write and delete named text files can back the memory."""

    name: str

    async def list_files(self) -> List[RemoteFile]: ...
    async def read_file(self, file: RemoteFile) -> str: ...
    async def write_file(self, filename: str, content: str,
                         file: Optional[RemoteFile]) -> RemoteFile: ...
    async def delete_file(self, file: RemoteFile) -> None: ...


# ---------------------------------------------------------------------------
# Local folder
# ---------------------------------------------------------------------------

class LocalFolderRemote:
    """A directory of .md files.

    This is a first-class option, not just a test double: pointed at a folder
    that Drive Desktop, Syncthing, or git already replicates, it gives the
    same shared-source-of-truth behaviour with no OAuth at all.
    """

    def __init__(self, directory: str):
        self.directory = Path(directory).expanduser()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.name = f"local:{self.directory}"

    async def list_files(self) -> List[RemoteFile]:
        out: List[RemoteFile] = []
        for path in sorted(self.directory.glob("*.md")):
            stat = path.stat()
            out.append(RemoteFile(name=path.name, file_id=str(path),
                                  modified_time=str(stat.st_mtime)))
        return out

    async def read_file(self, file: RemoteFile) -> str:
        return Path(file.file_id).read_text(encoding="utf-8")

    async def write_file(self, filename: str, content: str,
                         file: Optional[RemoteFile]) -> RemoteFile:
        path = Path(file.file_id) if file else self.directory / filename
        path.write_text(content, encoding="utf-8")
        return RemoteFile(name=path.name, file_id=str(path),
                          modified_time=str(path.stat().st_mtime))

    async def delete_file(self, file: RemoteFile) -> None:
        Path(file.file_id).unlink(missing_ok=True)


# ---------------------------------------------------------------------------
# Google Drive
# ---------------------------------------------------------------------------

class DriveAuthError(RuntimeError):
    """Raised when Drive credentials are missing or rejected. Surfaced to the
    caller verbatim — a sync that cannot authenticate must never look like a
    sync that found nothing to do."""


@dataclass
class DriveConfig:
    client_id: str = ""
    client_secret: str = ""
    refresh_token: str = ""
    folder_name: str = "PlatFormula Memory"
    folder_id: str = ""

    @classmethod
    def from_env(cls) -> "DriveConfig":
        return cls(
            client_id=os.environ.get("PF1_DRIVE_CLIENT_ID", "").strip(),
            client_secret=os.environ.get("PF1_DRIVE_CLIENT_SECRET", "").strip(),
            refresh_token=os.environ.get("PF1_DRIVE_REFRESH_TOKEN", "").strip(),
            folder_name=os.environ.get("PF1_DRIVE_FOLDER", "PlatFormula Memory").strip()
                        or "PlatFormula Memory",
            folder_id=os.environ.get("PF1_DRIVE_FOLDER_ID", "").strip(),
        )

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret and self.refresh_token)

    def missing(self) -> List[str]:
        gaps = []
        if not self.client_id: gaps.append("PF1_DRIVE_CLIENT_ID")
        if not self.client_secret: gaps.append("PF1_DRIVE_CLIENT_SECRET")
        if not self.refresh_token: gaps.append("PF1_DRIVE_REFRESH_TOKEN")
        return gaps


class GoogleDriveRemote:
    """Drive v3 client scoped to a single folder.

    Uses the refresh-token grant: the one-time browser consent happens out of
    band (scripts/google-drive-auth.py) and this process only ever holds a
    refresh token, exchanging it for short-lived access tokens.
    """

    def __init__(self, config: DriveConfig, http: Optional[httpx.AsyncClient] = None):
        self.config = config
        self.name = f"gdrive:{config.folder_name}"
        self._http = http
        self._owns_http = http is None
        self._access_token: str = ""
        self._folder_id: str = config.folder_id

    async def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=30.0)
        return self._http

    async def aclose(self) -> None:
        if self._owns_http and self._http is not None:
            await self._http.aclose()
            self._http = None

    async def _token(self) -> str:
        if self._access_token:
            return self._access_token
        if not self.config.configured:
            raise DriveAuthError(
                "Google Drive is not configured — missing: "
                + ", ".join(self.config.missing())
                + ". Run scripts/google-drive-auth.py to obtain a refresh token."
            )
        http = await self._client()
        resp = await http.post(GOOGLE_TOKEN_URL, data={
            "client_id": self.config.client_id,
            "client_secret": self.config.client_secret,
            "refresh_token": self.config.refresh_token,
            "grant_type": "refresh_token",
        })
        if resp.status_code != 200:
            raise DriveAuthError(
                f"Google rejected the refresh token (HTTP {resp.status_code}): {resp.text[:300]}"
            )
        token = resp.json().get("access_token", "")
        if not token:
            raise DriveAuthError(f"Google returned no access_token: {resp.text[:300]}")
        self._access_token = token
        return token

    async def _headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {await self._token()}"}

    async def folder_id(self) -> str:
        """Find the memory folder by name, creating it on first use."""
        if self._folder_id:
            return self._folder_id
        http = await self._client()
        # Escape single quotes: they terminate the string in Drive's query
        # grammar and would otherwise let a folder name break the query.
        safe = self.config.folder_name.replace("\\", "\\\\").replace("'", "\\'")
        q = (f"name = '{safe}' and mimeType = '{FOLDER_MIME}' and trashed = false")
        resp = await http.get(f"{DRIVE_API}/files", headers=await self._headers(),
                              params={"q": q, "fields": "files(id,name)", "pageSize": 10})
        if resp.status_code != 200:
            raise DriveAuthError(f"Drive folder lookup failed (HTTP {resp.status_code}): {resp.text[:300]}")
        files = resp.json().get("files", [])
        if files:
            self._folder_id = files[0]["id"]
            return self._folder_id
        created = await http.post(
            f"{DRIVE_API}/files", headers=await self._headers(),
            json={"name": self.config.folder_name, "mimeType": FOLDER_MIME},
        )
        if created.status_code not in (200, 201):
            raise DriveAuthError(f"Could not create Drive folder (HTTP {created.status_code}): {created.text[:300]}")
        self._folder_id = created.json()["id"]
        return self._folder_id

    async def list_files(self) -> List[RemoteFile]:
        http = await self._client()
        parent = await self.folder_id()
        out: List[RemoteFile] = []
        page_token = ""
        while True:
            params: Dict[str, Any] = {
                "q": f"'{parent}' in parents and trashed = false",
                "fields": "nextPageToken, files(id,name,modifiedTime)",
                "pageSize": 200,
            }
            if page_token:
                params["pageToken"] = page_token
            resp = await http.get(f"{DRIVE_API}/files", headers=await self._headers(), params=params)
            if resp.status_code != 200:
                raise DriveAuthError(f"Drive list failed (HTTP {resp.status_code}): {resp.text[:300]}")
            data = resp.json()
            for f in data.get("files", []):
                if f.get("name", "").lower().endswith(".md"):
                    out.append(RemoteFile(name=f["name"], file_id=f["id"],
                                          modified_time=f.get("modifiedTime", "")))
            page_token = data.get("nextPageToken", "")
            if not page_token:
                break
        return out

    async def read_file(self, file: RemoteFile) -> str:
        http = await self._client()
        resp = await http.get(f"{DRIVE_API}/files/{file.file_id}",
                              headers=await self._headers(), params={"alt": "media"})
        if resp.status_code != 200:
            raise DriveAuthError(f"Drive read failed (HTTP {resp.status_code}): {resp.text[:200]}")
        return resp.text

    async def write_file(self, filename: str, content: str,
                         file: Optional[RemoteFile]) -> RemoteFile:
        http = await self._client()
        headers = await self._headers()
        if file:
            resp = await http.patch(
                f"{DRIVE_UPLOAD}/files/{file.file_id}",
                headers={**headers, "Content-Type": MARKDOWN_MIME},
                params={"uploadType": "media", "fields": "id,name,modifiedTime"},
                content=content.encode("utf-8"),
            )
        else:
            parent = await self.folder_id()
            # Multipart: metadata part then the body, per Drive's upload API.
            boundary = "pf1-memory-boundary"
            meta = (
                '{"name": %s, "parents": ["%s"], "mimeType": "%s"}'
                % (_json_str(filename), parent, MARKDOWN_MIME)
            )
            body = (
                f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n"
                f"--{boundary}\r\nContent-Type: {MARKDOWN_MIME}\r\n\r\n{content}\r\n"
                f"--{boundary}--\r\n"
            )
            resp = await http.post(
                f"{DRIVE_UPLOAD}/files",
                headers={**headers, "Content-Type": f"multipart/related; boundary={boundary}"},
                params={"uploadType": "multipart", "fields": "id,name,modifiedTime"},
                content=body.encode("utf-8"),
            )
        if resp.status_code not in (200, 201):
            raise DriveAuthError(f"Drive write failed (HTTP {resp.status_code}): {resp.text[:300]}")
        data = resp.json()
        return RemoteFile(name=data.get("name", filename), file_id=data["id"],
                          modified_time=data.get("modifiedTime", ""))

    async def delete_file(self, file: RemoteFile) -> None:
        http = await self._client()
        resp = await http.delete(f"{DRIVE_API}/files/{file.file_id}", headers=await self._headers())
        if resp.status_code not in (200, 204):
            raise DriveAuthError(f"Drive delete failed (HTTP {resp.status_code}): {resp.text[:200]}")


def _json_str(s: str) -> str:
    import json
    return json.dumps(s)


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
    """Reconcile local skills against the remote folder.

    Returns the report and the list of skills the caller should persist
    locally (pulled or newly discovered). The engine itself does no database
    work — that keeps it pure enough to test exhaustively.
    """
    report = SyncReport(remote=getattr(remote, "name", "remote"), dry_run=dry_run)
    to_persist: List[Skill] = []

    remote_files = await remote.list_files()
    remote_by_slug: Dict[str, tuple[RemoteFile, Skill]] = {}
    for rf in remote_files:
        try:
            text = await remote.read_file(rf)
        except Exception as e:  # a single unreadable file must not sink the run
            report.errors.append(f"could not read {rf.name}: {type(e).__name__}: {e}")
            continue
        parsed = from_markdown(text, fallback_slug=slug_from_filename(rf.name))
        remote_by_slug[parsed.slug] = (rf, parsed)

    local_by_slug = {s.slug: s for s in local_skills}

    for slug in sorted(set(local_by_slug) | set(remote_by_slug)):
        local = local_by_slug.get(slug)
        pair = remote_by_slug.get(slug)

        if local and not pair:
            if not dry_run:
                await remote.write_file(filename_for(local), to_markdown(local), None)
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
                await remote.write_file(filename_for(local), to_markdown(local), rf)
            report.actions.append(SyncAction(slug, "pushed", "local is ahead",
                                             local.revision, rskill.revision))
            continue

        if rskill.revision > local.revision:
            # Preserve local identity so the record does not fork just because
            # another tool wrote the file.
            rskill.id = local.id
            rskill.created_at = local.created_at
            to_persist.append(rskill)
            report.actions.append(SyncAction(slug, "pulled",
                                             f"shared folder is ahead ({rskill.source_agent})",
                                             local.revision, rskill.revision))
            continue

        # Same revision, different content — a genuine divergence.
        if conflict_policy == "prefer_local":
            if not dry_run:
                bumped = local.with_content(body=local.body + "\n")
                bumped.body = local.body
                bumped.checksum = local.checksum
                bumped.revision = max(local.revision, rskill.revision) + 1
                await remote.write_file(filename_for(bumped), to_markdown(bumped), rf)
                to_persist.append(bumped)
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


def build_remote(kind: str = "") -> SyncRemote:
    """Pick a remote from configuration.

    Defaults to the local folder because it always works; Drive is used when
    it is actually configured, so a half-set-up Drive never silently becomes
    a no-op sync against a directory nobody looks at.
    """
    kind = (kind or os.environ.get("PF1_MEMORY_REMOTE", "")).strip().lower()
    if kind == "gdrive" or (not kind and DriveConfig.from_env().configured):
        return GoogleDriveRemote(DriveConfig.from_env())
    default_dir = str(Path(__file__).parent / "data" / "memory")
    return LocalFolderRemote(os.environ.get("PF1_MEMORY_LOCAL_DIR", default_dir))
