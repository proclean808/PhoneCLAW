"""Unit tests for the sqlite document store.

These run without a server: they exercise store.py directly, because the
control plane's correctness now rests on this shim behaving like the Mongo
API the routes were written against.
"""
import asyncio
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from store import SqliteDatabase, _matches  # noqa: E402


@pytest.fixture
def db(tmp_path):
    database = SqliteDatabase(str(tmp_path / "test.db"))
    yield database
    asyncio.get_event_loop_policy().new_event_loop().run_until_complete(database.close())


def run(coro):
    return asyncio.run(coro)


class TestMatcher:
    def test_empty_query_matches_everything(self):
        assert _matches({"a": 1}, {}) is True

    def test_equality(self):
        assert _matches({"id": "x"}, {"id": "x"}) is True
        assert _matches({"id": "x"}, {"id": "y"}) is False

    def test_none_matches_missing_key(self):
        # Mongo treats {"resolution": None} as "null or absent"; the approvals
        # list endpoint depends on that exact behaviour.
        assert _matches({"id": "a"}, {"resolution": None}) is True
        assert _matches({"id": "a", "resolution": None}, {"resolution": None}) is True
        assert _matches({"id": "a", "resolution": "approved"}, {"resolution": None}) is False


class TestCrud:
    def test_insert_and_find_one(self, db):
        async def go():
            await db.things.insert_one({"id": "1", "label": "first"})
            got = await db.things.find_one({"id": "1"})
            assert got["label"] == "first"
            assert await db.things.find_one({"id": "nope"}) is None
        run(go())

    def test_collections_are_isolated(self, db):
        async def go():
            await db.alpha.insert_one({"id": "shared", "from": "alpha"})
            await db.beta.insert_one({"id": "shared", "from": "beta"})
            assert (await db.alpha.find_one({"id": "shared"}))["from"] == "alpha"
            assert (await db.beta.find_one({"id": "shared"}))["from"] == "beta"
        run(go())

    def test_upsert_creates_then_merges(self, db):
        async def go():
            await db.caps.update_one({"id": "c1"}, {"$set": {"id": "c1", "label": "one"}}, upsert=True)
            assert (await db.caps.find_one({"id": "c1"}))["label"] == "one"
            # A second upsert must update in place, not duplicate — seeding
            # runs on every boot and must stay idempotent.
            await db.caps.update_one({"id": "c1"}, {"$set": {"id": "c1", "label": "two"}}, upsert=True)
            assert await db.caps.count_documents({}) == 1
            assert (await db.caps.find_one({"id": "c1"}))["label"] == "two"
        run(go())

    def test_update_one_without_upsert_is_a_noop_on_missing(self, db):
        async def go():
            await db.caps.update_one({"id": "ghost"}, {"$set": {"label": "x"}})
            assert await db.caps.count_documents({}) == 0
        run(go())

    def test_update_one_preserves_unset_fields(self, db):
        async def go():
            await db.p.insert_one({"id": "p1", "label": "orig", "greeting": "hi"})
            await db.p.update_one({"id": "p1"}, {"$set": {"label": "new"}})
            doc = await db.p.find_one({"id": "p1"})
            assert doc["label"] == "new"
            assert doc["greeting"] == "hi"
        run(go())

    def test_delete_one_reports_count(self, db):
        async def go():
            await db.p.insert_one({"id": "p1"})
            assert (await db.p.delete_one({"id": "p1"})).deleted_count == 1
            assert (await db.p.delete_one({"id": "p1"})).deleted_count == 0
        run(go())

    def test_count_with_query(self, db):
        async def go():
            await db.ap.insert_one({"id": "a", "resolution": None})
            await db.ap.insert_one({"id": "b", "resolution": "approved"})
            await db.ap.insert_one({"id": "c"})
            assert await db.ap.count_documents({}) == 3
            assert await db.ap.count_documents({"resolution": None}) == 2
        run(go())


class TestCursor:
    def test_sort_descending_and_limit(self, db):
        async def go():
            for i, ts in enumerate(["2024-01-01", "2024-03-01", "2024-02-01"]):
                await db.audit.insert_one({"id": str(i), "started_at": ts})
            docs = await db.audit.find({}).sort("started_at", -1).to_list(100)
            assert [d["started_at"] for d in docs] == ["2024-03-01", "2024-02-01", "2024-01-01"]
            assert len(await db.audit.find({}).sort("started_at", -1).to_list(2)) == 2
        run(go())

    def test_sort_tolerates_missing_field(self, db):
        async def go():
            await db.audit.insert_one({"id": "has", "started_at": "2024-01-01"})
            await db.audit.insert_one({"id": "missing"})
            docs = await db.audit.find({}).sort("started_at", -1).to_list(10)
            # Must not raise, and the record with a real timestamp leads.
            assert docs[0]["id"] == "has"
        run(go())

    def test_find_filters_by_query(self, db):
        async def go():
            await db.ap.insert_one({"id": "a", "resolution": None})
            await db.ap.insert_one({"id": "b", "resolution": "denied"})
            open_ones = await db.ap.find({"resolution": None}).to_list(10)
            assert [d["id"] for d in open_ones] == ["a"]
        run(go())


class TestPersistence:
    def test_data_survives_reopen(self, tmp_path):
        path = str(tmp_path / "persist.db")

        async def write():
            d = SqliteDatabase(path)
            await d.things.insert_one({"id": "keep", "v": 42})
            await d.close()

        async def read():
            d = SqliteDatabase(path)
            got = await d.things.find_one({"id": "keep"})
            await d.close()
            return got

        run(write())
        assert run(read())["v"] == 42

    def test_ping(self, db):
        assert run(db.command("ping")) == {"ok": 1}
