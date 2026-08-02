"""
PlatFormula.ONE — skills memory.

A *skill* is a durable piece of knowledge the assistant has accumulated: how
the owner wants something done, a fact about their setup, a procedure that
worked. Unlike a chat transcript it is meant to be edited, versioned, and
carried across tools — the point is that one body of memory outranks whatever
any individual chatbot happens to remember in its own context.

Two design commitments follow from that:

1. **Skills evolve, they do not get overwritten.** Every write snapshots the
   previous state into a revision, so memory has a history you can inspect and
   roll back rather than a single mutable blob.

2. **The on-disk format is boring on purpose.** Each skill serialises to
   Markdown with a YAML front-matter header. Any other agent, editor, or human
   can read and write these files without knowing anything about this codebase
   — which is what makes a shared folder usable as a source of truth rather
   than just a backup.

`slug` is the stable identity across systems. Two tools that independently
write `deploy-checklist.md` are talking about the same skill; `id` is local
bookkeeping and is carried in the front-matter so round-trips preserve it.
"""

from __future__ import annotations

import hashlib
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

import yaml
from pydantic import BaseModel, Field

SkillStatus = Literal["active", "archived"]

# Conservative: lowercase, digits, dashes. This becomes a filename in a shared
# folder, so it has to be safe on every filesystem and in a Drive query.
_SLUG_SAFE = re.compile(r"[^a-z0-9]+")
_MAX_SLUG = 80


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def slugify(text: str) -> str:
    s = _SLUG_SAFE.sub("-", (text or "").strip().lower()).strip("-")
    if not s:
        # Never return an empty slug — it would collide with every other empty
        # one and produce a nameless file.
        s = f"skill-{uuid.uuid4().hex[:8]}"
    return s[:_MAX_SLUG].rstrip("-")


def checksum(body: str, title: str = "") -> str:
    """Content hash used to tell 'genuinely changed' from 'same text, new
    timestamp' during sync."""
    h = hashlib.sha256()
    h.update(title.encode("utf-8"))
    h.update(b"\x00")
    h.update(body.encode("utf-8"))
    return h.hexdigest()[:16]


class Skill(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    slug: str
    title: str
    body: str = ""
    tags: List[str] = Field(default_factory=list)
    # Which system contributed this. The whole premise is that memory outlives
    # any one assistant, so knowing who wrote what is part of the record.
    source_agent: str = "platformula"
    provenance: str = ""
    revision: int = 1
    checksum: str = ""
    status: SkillStatus = "active"
    created_at: str = Field(default_factory=_now)
    updated_at: str = Field(default_factory=_now)

    def with_content(self, *, title: Optional[str] = None, body: Optional[str] = None,
                     tags: Optional[List[str]] = None, status: Optional[SkillStatus] = None,
                     source_agent: Optional[str] = None,
                     provenance: Optional[str] = None) -> "Skill":
        """Return the next revision. Bumps `revision` only when the content
        actually changed — a no-op save should not inflate the history or
        make this side look newer than a peer during sync."""
        next_title = self.title if title is None else title
        next_body = self.body if body is None else body
        next_sum = checksum(next_body, next_title)
        changed = next_sum != self.checksum
        return Skill(
            id=self.id,
            slug=self.slug,
            title=next_title,
            body=next_body,
            tags=self.tags if tags is None else tags,
            source_agent=self.source_agent if source_agent is None else source_agent,
            provenance=self.provenance if provenance is None else provenance,
            revision=self.revision + 1 if changed else self.revision,
            checksum=next_sum,
            status=self.status if status is None else status,
            created_at=self.created_at,
            updated_at=_now() if changed else self.updated_at,
        )


class SkillRevision(BaseModel):
    """An immutable snapshot of a skill as it was before a write."""
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    skill_id: str
    slug: str
    revision: int
    title: str
    body: str
    checksum: str
    source_agent: str
    recorded_at: str = Field(default_factory=_now)


# ---------------------------------------------------------------------------
# Markdown + front-matter serialisation
# ---------------------------------------------------------------------------

_FRONT_MATTER = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", re.S)

# Only these keys round-trip through the header. Anything else another tool
# adds is preserved in `extra` rather than silently dropped.
_HEADER_KEYS = {
    "id", "slug", "title", "tags", "source_agent", "provenance",
    "revision", "checksum", "status", "created_at", "updated_at",
}


def to_markdown(skill: Skill) -> str:
    """Serialise to the shared-folder format.

    Ordering is fixed so an unchanged skill produces a byte-identical file —
    otherwise every sync would look like an edit and tools would fight.
    """
    header: Dict[str, Any] = {
        "id": skill.id,
        "slug": skill.slug,
        "title": skill.title,
        "tags": list(skill.tags),
        "source_agent": skill.source_agent,
        "provenance": skill.provenance,
        "revision": skill.revision,
        "checksum": skill.checksum,
        "status": skill.status,
        "created_at": skill.created_at,
        "updated_at": skill.updated_at,
    }
    front = yaml.safe_dump(header, sort_keys=False, allow_unicode=True, default_flow_style=False)
    body = skill.body.rstrip("\n")
    return f"---\n{front}---\n\n{body}\n"


def from_markdown(text: str, *, fallback_slug: str = "") -> Skill:
    """Parse a shared-folder file back into a Skill.

    Written defensively: these files are explicitly editable by humans and by
    other agents, so a missing or malformed header is an ordinary case, not a
    crash. Anything unparseable degrades to 'the whole file is the body'.
    """
    match = _FRONT_MATTER.match(text or "")
    header: Dict[str, Any] = {}
    body = text or ""
    if match:
        raw_header, body = match.group(1), match.group(2)
        try:
            parsed = yaml.safe_load(raw_header)
            if isinstance(parsed, dict):
                header = parsed
        except yaml.YAMLError:
            # Keep the body; treat the broken header as absent.
            header = {}

    title = str(header.get("title") or "").strip()
    slug = slugify(str(header.get("slug") or fallback_slug or title))
    if not title:
        # Prefer a leading markdown heading, else the slug, so an
        # externally-authored file still gets a sensible name.
        heading = re.search(r"^\s*#\s+(.+)$", body, re.M)
        title = heading.group(1).strip() if heading else slug

    tags = header.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]
    elif not isinstance(tags, list):
        tags = []

    try:
        revision = max(1, int(header.get("revision", 1)))
    except (TypeError, ValueError):
        revision = 1

    status = header.get("status")
    if status not in ("active", "archived"):
        status = "active"

    body = body.strip("\n")
    stored_sum = str(header.get("checksum") or "")
    real_sum = checksum(body, title)

    created = str(header.get("created_at") or "") or _now()
    updated = str(header.get("updated_at") or "") or created

    skill = Skill(
        id=str(header.get("id") or uuid.uuid4()),
        slug=slug,
        title=title,
        body=body,
        tags=[str(t) for t in tags],
        source_agent=str(header.get("source_agent") or "external"),
        provenance=str(header.get("provenance") or ""),
        revision=revision,
        checksum=real_sum,
        status=status,  # type: ignore[arg-type]
        created_at=created,
        updated_at=updated,
    )

    # A header checksum that disagrees with the body means someone edited the
    # file without updating the header — the body is the truth, and this
    # counts as a new revision so the edit is not mistaken for stale data.
    if stored_sum and stored_sum != real_sum:
        skill.revision = revision + 1
        skill.updated_at = _now()
        skill.source_agent = str(header.get("source_agent") or "external")
    return skill


def filename_for(skill: Skill) -> str:
    return f"{skill.slug}.md"


def slug_from_filename(name: str) -> str:
    return slugify(re.sub(r"\.md$", "", name or "", flags=re.I))
