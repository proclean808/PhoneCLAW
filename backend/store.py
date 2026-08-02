"""
PlatFormula.ONE — persistence layer.

The control plane is meant to run *on the phone*. Termux on an S26 has no
MongoDB package for aarch64, so Mongo cannot be the only option or the
product cannot ship on its own target device. This module provides a small
document store with two interchangeable backends:

- **sqlite** (default) — stdlib `sqlite3` only, no extra packages to install
  in Termux. Documents are stored as JSON blobs keyed by collection + id.
- **mongo** — used when `MONGO_URL` is set and `motor` is importable, so the
  existing container/server deployment keeps working unchanged.

Both expose the same narrow async interface that `server.py` already uses
(`find`, `find_one`, `insert_one`, `update_one`, `delete_one`,
`count_documents`, plus `command("ping")`), so route code is backend-agnostic.

Only the query features the control plane actually needs are supported:
equality matching on top-level fields (including `None`), single-field sort,
and limit. Filtering and sorting for the sqlite backend happen in Python
after loading a collection — at the scale this runs at (a few thousand audit
records on one phone) that is the right trade for having zero dependencies
and no query-translation bugs.
"""

from __future__ import annotations

import asyncio
import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional


def _matches(doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
    """Equality-only matcher. `{"resolution": None}` matches a missing key too,
    which mirrors how Mongo treats a null equality check."""
    for key, expected in query.items():
        actual = doc.get(key)
        if expected is None:
            if actual is not None:
                return False
        elif actual != expected:
            return False
    return True


def _strip_private(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in doc.items() if k != "_id"}


# ---------------------------------------------------------------------------
# SQLite backend
# ---------------------------------------------------------------------------

class _SqliteCursor:
    """Deferred query so callers can chain `.sort(...).to_list(n)` like motor."""

    def __init__(self, coll: "_SqliteCollection", query: Dict[str, Any]):
        self._coll = coll
        self._query = query
        self._sort: Optional[tuple[str, int]] = None

    def sort(self, field: str, direction: int = 1) -> "_SqliteCursor":
        self._sort = (field, direction)
        return self

    async def to_list(self, length: Optional[int] = None) -> List[Dict[str, Any]]:
        docs = await self._coll._load_matching(self._query)
        if self._sort:
            field, direction = self._sort
            # Documents missing the sort field always land at the end, in both
            # directions — a record with no timestamp should never head the
            # timeline. Reversing a combined key would have flipped that, so
            # the two groups are sorted and concatenated separately.
            present = [d for d in docs if d.get(field) is not None]
            absent = [d for d in docs if d.get(field) is None]
            try:
                present.sort(key=lambda d: d[field], reverse=direction < 0)
            except TypeError:
                # Mixed value types in one field: fall back to string order
                # rather than failing the request.
                present.sort(key=lambda d: str(d[field]), reverse=direction < 0)
            docs = present + absent
        if length is not None:
            docs = docs[:length]
        return docs


class _SqliteCollection:
    def __init__(self, db: "SqliteDatabase", name: str):
        self._db = db
        self._name = name

    async def _load_matching(self, query: Dict[str, Any]) -> List[Dict[str, Any]]:
        # Push an id lookup down to SQL; anything else scans the collection.
        doc_id = query.get("id") if isinstance(query.get("id"), str) else None
        if doc_id is not None:
            rows = await self._db._fetch(
                "SELECT doc FROM documents WHERE collection = ? AND id = ?",
                (self._name, doc_id),
            )
        else:
            rows = await self._db._fetch(
                "SELECT doc FROM documents WHERE collection = ?", (self._name,)
            )
        docs = [json.loads(r[0]) for r in rows]
        return [d for d in docs if _matches(d, query)]

    def find(self, query: Optional[Dict[str, Any]] = None,
             projection: Optional[Dict[str, Any]] = None) -> _SqliteCursor:
        return _SqliteCursor(self, query or {})

    async def find_one(self, query: Optional[Dict[str, Any]] = None,
                       projection: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        docs = await self._load_matching(query or {})
        return docs[0] if docs else None

    async def insert_one(self, doc: Dict[str, Any]) -> None:
        clean = _strip_private(doc)
        await self._db._execute(
            "INSERT OR REPLACE INTO documents (collection, id, doc) VALUES (?, ?, ?)",
            (self._name, str(clean.get("id")), json.dumps(clean)),
        )

    async def update_one(self, query: Dict[str, Any], update: Dict[str, Any],
                         upsert: bool = False) -> None:
        patch = update.get("$set", {})
        existing = await self.find_one(query)
        if existing is None:
            if not upsert:
                return
            merged = {**query, **patch}
        else:
            merged = {**existing, **patch}
        merged = _strip_private(merged)
        await self._db._execute(
            "INSERT OR REPLACE INTO documents (collection, id, doc) VALUES (?, ?, ?)",
            (self._name, str(merged.get("id")), json.dumps(merged)),
        )

    async def delete_one(self, query: Dict[str, Any]) -> "_DeleteResult":
        existing = await self.find_one(query)
        if existing is None:
            return _DeleteResult(0)
        await self._db._execute(
            "DELETE FROM documents WHERE collection = ? AND id = ?",
            (self._name, str(existing.get("id"))),
        )
        return _DeleteResult(1)

    async def count_documents(self, query: Optional[Dict[str, Any]] = None) -> int:
        return len(await self._load_matching(query or {}))


class _DeleteResult:
    def __init__(self, deleted_count: int):
        self.deleted_count = deleted_count


class SqliteDatabase:
    """Document store over stdlib sqlite3.

    All statements run on a worker thread behind a lock: sqlite3 connections
    are not safe to share across concurrent writers, and the lock keeps the
    read-modify-write in `update_one` atomic with respect to other callers.
    """

    backend = "sqlite"

    def __init__(self, path: str):
        self.path = path
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.execute(
            """CREATE TABLE IF NOT EXISTS documents (
                   collection TEXT NOT NULL,
                   id         TEXT NOT NULL,
                   doc        TEXT NOT NULL,
                   PRIMARY KEY (collection, id)
               )"""
        )
        self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents (collection)"
        )
        # WAL keeps reads from blocking the writer, which matters when the
        # timeline polls while a plan is executing.
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.commit()
        self._lock = asyncio.Lock()

    async def _execute(self, sql: str, params: tuple = ()) -> None:
        async with self._lock:
            def run():
                self._conn.execute(sql, params)
                self._conn.commit()
            await asyncio.to_thread(run)

    async def _fetch(self, sql: str, params: tuple = ()) -> List[tuple]:
        async with self._lock:
            def run():
                return self._conn.execute(sql, params).fetchall()
            return await asyncio.to_thread(run)

    def __getitem__(self, name: str) -> _SqliteCollection:
        return _SqliteCollection(self, name)

    def __getattr__(self, name: str) -> _SqliteCollection:
        if name.startswith("_"):
            raise AttributeError(name)
        return _SqliteCollection(self, name)

    async def command(self, cmd: str) -> Dict[str, Any]:
        if cmd == "ping":
            await self._fetch("SELECT 1")
            return {"ok": 1}
        raise NotImplementedError(f"sqlite store does not implement command: {cmd}")

    async def close(self) -> None:
        async with self._lock:
            await asyncio.to_thread(self._conn.close)


# ---------------------------------------------------------------------------
# Mongo backend
# ---------------------------------------------------------------------------

class MongoDatabase:
    """Thin pass-through to motor so existing Mongo deployments are unchanged."""

    backend = "mongo"

    def __init__(self, url: str, db_name: str):
        from motor.motor_asyncio import AsyncIOMotorClient
        self._client = AsyncIOMotorClient(url)
        self._db = self._client[db_name]

    def __getitem__(self, name: str):
        return self._db[name]

    def __getattr__(self, name: str):
        if name.startswith("_"):
            raise AttributeError(name)
        return getattr(self._db, name)

    async def command(self, cmd: str):
        return await self._db.command(cmd)

    async def close(self) -> None:
        self._client.close()


# ---------------------------------------------------------------------------
# Selection
# ---------------------------------------------------------------------------

def get_store():
    """Pick a backend. Mongo when explicitly configured and importable,
    otherwise sqlite — which is what runs on the phone."""
    mongo_url = os.environ.get("MONGO_URL", "").strip()
    if mongo_url:
        db_name = os.environ.get("DB_NAME", "platformula").strip() or "platformula"
        try:
            return MongoDatabase(mongo_url, db_name)
        except ImportError:
            # Being explicit beats silently downgrading a configured backend.
            raise RuntimeError(
                "MONGO_URL is set but the 'motor' package is not installed. "
                "Install motor, or unset MONGO_URL to use the sqlite store."
            )
    default_path = str(Path(__file__).parent / "data" / "platformula.db")
    return SqliteDatabase(os.environ.get("PF1_DB_PATH", default_path))
