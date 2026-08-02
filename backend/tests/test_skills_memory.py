"""Unit tests for skills memory and the sync engine.

These run in-process against a LocalFolderRemote, so the full reconcile logic
is covered without Google credentials — which is exactly why the remote is an
interface.
"""
import asyncio
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from skills import (  # noqa: E402
    Skill, checksum, from_markdown, to_markdown, slugify, slug_from_path,
    path_for, summarise,
)
from memory_sync import (  # noqa: E402
    LocalFolderRemote, sync_skills, is_conflict_copy, resolve_memory_dir,
)


def run(coro):
    return asyncio.run(coro)


def make(slug="a-skill", title="A skill", body="body text", revision=1, **kw) -> Skill:
    return Skill(slug=slug, title=title, body=body, revision=revision,
                 checksum=checksum(body, title), **kw)


def write_skill(root: Path, slug: str, content: str) -> Path:
    """Write a skill in the standard `<name>/SKILL.md` layout."""
    path = root / slug / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


def write_flat(root: Path, slug: str, content: str) -> Path:
    """Write a skill in the legacy flat layout."""
    path = root / f"{slug}.md"
    path.write_text(content, encoding="utf-8")
    return path


class TestSlugify:
    @pytest.mark.parametrize("raw,expected", [
        ("Deploy Checklist", "deploy-checklist"),
        ("  Spaces  Everywhere  ", "spaces-everywhere"),
        ("Weird!!!Chars###Here", "weird-chars-here"),
        ("already-fine", "already-fine"),
        ("Ünicode Stuff", "nicode-stuff"),
    ])
    def test_shapes(self, raw, expected):
        assert slugify(raw) == expected

    def test_never_empty(self):
        # An empty slug would collide with every other empty one.
        assert slugify("!!!").startswith("skill-")
        assert slugify("") != ""

    def test_filename_round_trip(self):
        assert slug_from_path("deploy-checklist.md") == "deploy-checklist"
        assert slug_from_path("Deploy-Checklist.MD") == "deploy-checklist"


class TestSerialisation:
    def test_round_trip_is_byte_identical(self):
        s = make(tags=["ops", "release"], provenance="session-1")
        once = to_markdown(s)
        twice = to_markdown(from_markdown(once))
        # If this drifts, every sync looks like an edit and tools fight.
        assert once == twice

    def test_parses_externally_authored_file_without_header(self):
        s = from_markdown("# Morning routine\n\nCheck the queue first.",
                          fallback_slug="morning-routine")
        assert s.slug == "morning-routine"
        assert s.title == "Morning routine"
        assert "Check the queue" in s.body
        assert s.source_agent == "external"

    def test_broken_yaml_header_keeps_the_body(self):
        text = "---\nthis: is: not: valid: yaml:\n---\n\nthe body survives"
        s = from_markdown(text, fallback_slug="fallback")
        assert "the body survives" in s.body

    def test_hand_edited_body_bumps_revision(self):
        # Someone edits the file in Drive and does not touch the header —
        # the body is the truth and the edit must not read as stale.
        s = make(revision=4)
        md = to_markdown(s).replace("body text", "body text, edited by hand")
        parsed = from_markdown(md)
        assert parsed.revision == 5
        assert parsed.checksum == checksum(parsed.body, parsed.title)

    def test_tags_accept_a_comma_string(self):
        text = "---\nslug: x\ntitle: X\ntags: one, two\n---\n\nbody"
        assert from_markdown(text).tags == ["one", "two"]


class TestRevisioning:
    def test_content_change_bumps_revision(self):
        s = make()
        nxt = s.with_content(body="different")
        assert nxt.revision == 2
        assert nxt.checksum != s.checksum

    def test_no_op_save_does_not_bump(self):
        # Otherwise an idle client could out-rank a peer's real edit.
        s = make()
        nxt = s.with_content(body=s.body, title=s.title)
        assert nxt.revision == s.revision
        assert nxt.updated_at == s.updated_at

    def test_identity_is_preserved(self):
        s = make()
        nxt = s.with_content(body="new")
        assert nxt.id == s.id and nxt.slug == s.slug and nxt.created_at == s.created_at


class TestSyncEngine:
    def test_pushes_local_only_skill(self, tmp_path):
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [make()]))
        assert [a.action for a in report.actions] == ["created_remote"]
        assert persist == []
        assert (tmp_path / "a-skill" / "SKILL.md").exists()

    def test_pulls_remote_only_skill(self, tmp_path):
        write_skill(tmp_path, "from-elsewhere",
                    to_markdown(make(slug="from-elsewhere", title="From elsewhere",
                                     source_agent="some-other-bot")))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, []))
        assert [a.action for a in report.actions] == ["created_local"]
        assert len(persist) == 1
        assert persist[0].slug == "from-elsewhere"

    def test_identical_content_is_unchanged(self, tmp_path):
        s = make()
        write_skill(tmp_path, "a-skill", to_markdown(s))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [s]))
        assert [a.action for a in report.actions] == ["unchanged"]
        assert persist == []

    def test_local_ahead_pushes(self, tmp_path):
        old = make(revision=1)
        write_skill(tmp_path, "a-skill", to_markdown(old))
        newer = old.with_content(body="local edit")   # revision 2
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [newer]))
        assert [a.action for a in report.actions] == ["pushed"]
        assert "local edit" in (tmp_path / "a-skill" / "SKILL.md").read_text()

    def test_remote_ahead_pulls_and_keeps_local_identity(self, tmp_path):
        local = make(revision=1)
        remote_version = local.with_content(body="edited elsewhere")
        remote_version.id = "a-different-id"
        write_skill(tmp_path, "a-skill", to_markdown(remote_version))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [local]))
        assert [a.action for a in report.actions] == ["pulled"]
        # The record must not fork just because another tool wrote the file.
        assert persist[0].id == local.id
        assert persist[0].created_at == local.created_at
        assert "edited elsewhere" in persist[0].body

    def test_divergence_at_same_revision_is_a_conflict(self, tmp_path):
        local = make(revision=3, body="local version")
        other = make(revision=3, body="remote version")
        write_skill(tmp_path, "a-skill", to_markdown(other))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [local]))
        assert [a.action for a in report.actions] == ["conflict"]
        # Neither side may be touched under the default policy.
        assert persist == []
        assert "remote version" in (tmp_path / "a-skill" / "SKILL.md").read_text()
        assert len(report.conflicts) == 1

    def test_prefer_remote_resolves_and_outranks_both(self, tmp_path):
        local = make(revision=3, body="local version")
        other = make(revision=3, body="remote version")
        write_skill(tmp_path, "a-skill", to_markdown(other))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [local], conflict_policy="prefer_remote"))
        assert [a.action for a in report.actions] == ["pulled"]
        assert persist[0].body == "remote version"
        assert persist[0].revision > 3

    def test_prefer_local_resolves_and_outranks_both(self, tmp_path):
        local = make(revision=3, body="local version")
        other = make(revision=3, body="remote version")
        write_skill(tmp_path, "a-skill", to_markdown(other))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [local], conflict_policy="prefer_local"))
        assert [a.action for a in report.actions] == ["pushed"]
        assert "local version" in (tmp_path / "a-skill" / "SKILL.md").read_text()
        assert persist and persist[0].revision > 3

    def test_dry_run_changes_nothing(self, tmp_path):
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [make()], dry_run=True))
        assert report.dry_run is True
        assert [a.action for a in report.actions] == ["created_remote"]
        assert list(tmp_path.glob("*.md")) == []

    def test_unreadable_file_is_reported_not_fatal(self, tmp_path):
        write_skill(tmp_path, "good", to_markdown(make(slug="good", title="Good")))
        bad = tmp_path / "bad" / "SKILL.md"
        bad.parent.mkdir(parents=True, exist_ok=True)
        bad.write_bytes(b"\xff\xfe\x00invalid utf-8 \xc3\x28")
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, []))
        assert any("bad" in e for e in report.errors)
        # The good file still synced.
        assert any(a.slug == "good" for a in report.actions)


class TestConflictCopyDetection:
    @pytest.mark.parametrize("name", [
        "deploy-checklist (1).md",
        "deploy-checklist (12).md",
        "notes (Bob's conflicted copy 2026-08-02).md",
        "notes.sync-conflict-20260802-114500-ABCDEFG.md",
        "notes (case-conflict).md",
    ])
    def test_recognises_replicator_conflict_copies(self, name):
        assert is_conflict_copy(name) is True

    @pytest.mark.parametrize("name", [
        "deploy-checklist.md",
        "release-v2.md",
        "notes-2026.md",
        "my (favourite) recipe.md",   # parenthetical text is not a digit suffix
    ])
    def test_leaves_ordinary_filenames_alone(self, name):
        assert is_conflict_copy(name) is False

    def test_conflict_copies_are_excluded_and_reported(self, tmp_path):
        good = make(slug="deploy-checklist", title="Deploy checklist")
        write_skill(tmp_path, "deploy-checklist", to_markdown(good))
        # What Drive Desktop leaves behind when two devices edit at once.
        (tmp_path / "deploy-checklist (1).md").write_text(
            to_markdown(make(slug="deploy-checklist", title="Deploy checklist",
                             body="a divergent edit")), encoding="utf-8")
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, [good]))
        # The conflict copy must not become a skill under a mangled slug.
        assert [a.slug for a in report.actions] == ["deploy-checklist"]
        assert report.conflict_files == ["deploy-checklist (1).md"]
        assert persist == []


class TestAtomicWrites:
    def test_no_temp_files_survive_a_write(self, tmp_path):
        remote = LocalFolderRemote(str(tmp_path))
        run(sync_skills(remote, [make()]))
        leftovers = [p.name for p in tmp_path.iterdir() if p.name.startswith(".pf1-tmp-")]
        assert leftovers == []
        assert (tmp_path / "a-skill" / "SKILL.md").exists()

    def test_overwrite_replaces_content_completely(self, tmp_path):
        remote = LocalFolderRemote(str(tmp_path))
        long_one = make(body="x" * 500)
        run(sync_skills(remote, [long_one]))
        short = long_one.with_content(body="tiny")
        run(sync_skills(remote, [short]))
        text = (tmp_path / "a-skill" / "SKILL.md").read_text()
        # A non-atomic truncating write could leave the old tail behind.
        assert "tiny" in text
        assert "xxxxx" not in text

    def test_dot_prefixed_files_are_ignored(self, tmp_path):
        (tmp_path / ".DS_Store.md").write_text("junk", encoding="utf-8")
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, []))
        assert report.actions == []
        assert persist == []


class TestMemoryDirResolution:
    def test_explicit_env_wins(self, monkeypatch, tmp_path):
        monkeypatch.setenv("PF1_MEMORY_LOCAL_DIR", str(tmp_path / "chosen"))
        assert resolve_memory_dir() == tmp_path / "chosen"

    def test_defaults_to_local_data_dir_not_a_guessed_cloud_path(self, monkeypatch):
        monkeypatch.delenv("PF1_MEMORY_LOCAL_DIR", raising=False)
        # Memory that works offline beats memory that guessed at a cloud path.
        assert resolve_memory_dir().parts[-2:] == ("data", "memory")


class TestDeletionSafety:
    def test_a_skill_missing_from_the_folder_is_re_created_not_deleted(self, tmp_path):
        # A partially-synced folder must never be able to erase memory.
        remote = LocalFolderRemote(str(tmp_path))
        skill = make()
        run(sync_skills(remote, [skill]))
        (tmp_path / "a-skill" / "SKILL.md").unlink()
        report, persist = run(sync_skills(remote, [skill]))
        assert [a.action for a in report.actions] == ["created_remote"]
        assert (tmp_path / "a-skill" / "SKILL.md").exists()


class TestAgentSkillsStandard:
    """The on-disk format is the Agent Skills open standard (SKILL.md), so
    Claude Code, Codex CLI, OpenCode and other readers can load these files
    directly. That interop is the entire reason the memory is shared."""

    def test_frontmatter_leads_with_name_and_description(self):
        s = make(title="Deploy checklist", body="Run the tests before pushing.")
        md = to_markdown(s)
        header = md.split("---")[1]
        lines = [ln for ln in header.strip().splitlines() if ln.strip()]
        assert lines[0].startswith("name:")
        assert lines[1].startswith("description:")

    def test_name_matches_the_parent_folder(self):
        s = make(slug="deploy-checklist")
        assert path_for(s) == "deploy-checklist/SKILL.md"
        assert from_markdown(to_markdown(s)).slug == "deploy-checklist"

    def test_name_stays_within_the_64_char_limit(self):
        s = make(slug=slugify("a " * 80))
        assert len(s.slug) <= 64
        assert not s.slug.endswith("-")

    def test_description_is_never_empty(self):
        # An empty description makes a skill invisible to description-based
        # matching — ours and every other agent's.
        s = from_markdown("---\nname: x\n---\n\nDo the thing carefully every time.")
        assert s.description
        assert "description:" in to_markdown(s)

    def test_reads_a_file_authored_to_the_standard(self):
        # Exactly what another agent would write: name + description, nothing else.
        text = ("---\n"
                "name: coffee-order\n"
                "description: How the owner takes their coffee.\n"
                "---\n\n"
                "Flat white, oat milk, no sugar.\n")
        s = from_markdown(text, fallback_slug="coffee-order")
        assert s.slug == "coffee-order"
        assert s.description == "How the owner takes their coffee."
        assert "Flat white" in s.body

    def test_explicit_description_survives_a_body_edit(self):
        s = make(description="A deliberately chosen description.")
        nxt = s.with_content(body="completely different body")
        assert nxt.description == "A deliberately chosen description."

    def test_derived_description_follows_the_body(self):
        s = make(title="T", body="First sentence here. Second one.")
        s.description = summarise(s.title, s.body)
        nxt = s.with_content(body="An entirely new first sentence. And more.")
        assert nxt.description == "An entirely new first sentence."


class TestLegacyLayoutMigration:
    """Adopting the standard must not orphan memory written before it."""

    def test_reads_a_legacy_flat_file(self, tmp_path):
        write_flat(tmp_path, "old-skill",
                   to_markdown(make(slug="old-skill", title="Old skill")))
        remote = LocalFolderRemote(str(tmp_path))
        report, persist = run(sync_skills(remote, []))
        assert [a.slug for a in report.actions] == ["old-skill"]
        assert persist[0].slug == "old-skill"

    def test_legacy_file_is_updated_in_place_not_duplicated(self, tmp_path):
        old = make(slug="old-skill", title="Old skill")
        write_flat(tmp_path, "old-skill", to_markdown(old))
        newer = old.with_content(body="updated body")
        remote = LocalFolderRemote(str(tmp_path))
        run(sync_skills(remote, [newer]))
        # Updated where it lives; no second copy under the folder layout.
        assert "updated body" in (tmp_path / "old-skill.md").read_text()
        assert not (tmp_path / "old-skill" / "SKILL.md").exists()

    def test_standard_layout_wins_when_both_exist(self, tmp_path):
        stale = make(slug="dupe", title="Dupe", body="stale flat copy")
        fresh = make(slug="dupe", title="Dupe", body="current standard copy")
        write_flat(tmp_path, "dupe", to_markdown(stale))
        write_skill(tmp_path, "dupe", to_markdown(fresh))
        remote = LocalFolderRemote(str(tmp_path))
        files = run(remote.list_files())
        # One skill, read from SKILL.md — otherwise migrating would resurrect
        # the stale copy on the next sync.
        assert len(files) == 1
        assert files[0].name == "dupe/SKILL.md"

    def test_slug_resolves_from_either_layout(self):
        assert slug_from_path("deploy-checklist/SKILL.md") == "deploy-checklist"
        assert slug_from_path("deploy-checklist.md") == "deploy-checklist"
        assert slug_from_path("Deploy-Checklist.MD") == "deploy-checklist"


class TestUsageTracking:
    def test_usage_counters_round_trip(self):
        s = make()
        s.used_count = 3
        s.last_used_at = "2026-08-02T00:00:00+00:00"
        back = from_markdown(to_markdown(s))
        assert back.used_count == 3
        assert back.last_used_at == "2026-08-02T00:00:00+00:00"

    def test_usage_survives_a_content_edit(self):
        s = make()
        s.used_count = 5
        assert s.with_content(body="new").used_count == 5
