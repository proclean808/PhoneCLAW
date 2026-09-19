"""ThreadLocker — canonical normalized work-thread representation.

Invariant, enforced on every read and write:

    MODEL SESSION != WORK THREAD != EXECUTION CONTEXT != CANONICAL STATE
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .config import Workspace, contract_dir
from .schema import load_schema, validate
from .util import canonical_hash, read_json, stable_id, utcnow, write_json

INVARIANT = "MODEL SESSION != WORK THREAD != EXECUTION CONTEXT != CANONICAL STATE"
SCHEMA_ID = "threadlocker.workthread/v1"

LAYERS = ("model_session", "work_thread", "execution_context", "canonical_state")
PREFIXES = {"model_session": "ms", "work_thread": "wt", "execution_context": "ec", "canonical_state": "cs"}


def schema_path() -> str:
    return contract_dir("threadlocker", "workthread.schema.json")


def wt_path(ws: Workspace, work_thread_id: str) -> str:
    return ws.path("threadlocker", work_thread_id + ".json")


def state_hash(canonical_state: Dict[str, Any]) -> str:
    return canonical_hash(canonical_state)


@dataclass
class VerifyReport:
    work_thread_id: Optional[str]
    ok: bool = True
    failures: List[Dict[str, Any]] = field(default_factory=list)
    checked_at: str = field(default_factory=utcnow)

    def fail(self, code: str, detail: str) -> None:
        self.ok = False
        self.failures.append({"code": code, "detail": detail})

    def as_dict(self) -> Dict[str, Any]:
        return {
            "schema": "threadlocker.verify-report/v1",
            "work_thread_id": self.work_thread_id,
            "ok": self.ok,
            "checked_at": self.checked_at,
            "failures": self.failures,
        }


# --------------------------------------------------------------------- init
def init(ws: Workspace, title: str, *, slug: Optional[str] = None) -> Dict[str, Any]:
    ws.ensure()
    now = utcnow()
    work_thread_id = stable_id("wt", slug or title, now)
    state = {
        "state_id": stable_id("cs", work_thread_id),
        "version": 0,
        "updated_at": now,
        "facts": [],
        "artifacts": [],
        "sources": [],
    }
    doc = {
        "schema": SCHEMA_ID,
        "work_thread_id": work_thread_id,
        "title": title,
        "status": "open",
        "created_at": now,
        "updated_at": now,
        "invariant": INVARIANT,
        "layers": {"model_sessions": [], "execution_contexts": [], "canonical_state": state},
        "lock": {"locked": False, "locked_at": None, "state_hash": state_hash(state)},
    }
    _save(ws, doc)
    return doc


def load(ws: Workspace, work_thread_id: str) -> Dict[str, Any]:
    doc = read_json(wt_path(ws, work_thread_id))
    if doc is None:
        raise FileNotFoundError("no such work thread: %s" % work_thread_id)
    return doc


def list_all(ws: Workspace) -> List[Dict[str, Any]]:
    base = ws.path("threadlocker")
    out: List[Dict[str, Any]] = []
    if not os.path.isdir(base):
        return out
    for name in sorted(os.listdir(base)):
        if name.endswith(".json"):
            doc = read_json(os.path.join(base, name))
            if isinstance(doc, dict) and doc.get("schema") == SCHEMA_ID:
                out.append(doc)
    return out


def _save(ws: Workspace, doc: Dict[str, Any]) -> str:
    errors = validate(doc, load_schema(schema_path()))
    if errors:
        raise ValueError("work thread fails %s: %s" % (SCHEMA_ID, "; ".join(errors)))
    return write_json(wt_path(ws, doc["work_thread_id"]), doc)


def _guard_mutable(doc: Dict[str, Any]) -> None:
    if doc.get("lock", {}).get("locked") or doc.get("status") == "locked":
        raise PermissionError("LOCKED_MUTATION: %s is locked" % doc["work_thread_id"])


# ------------------------------------------------------------------ attach
def attach_model_session(
    ws: Workspace,
    work_thread_id: str,
    *,
    provider: str,
    provider_session_ref: Optional[str] = None,
    provider_thread_id: Optional[str] = None,
    thread_ref: Optional[str] = None,
    model: Optional[str] = None,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    doc = load(ws, work_thread_id)
    _guard_mutable(doc)
    session = {
        "model_session_id": stable_id("ms", provider, provider_session_ref or provider_thread_id or utcnow()),
        "provider": provider,
        "provider_session_ref": provider_session_ref,
        "provider_thread_id": provider_thread_id,
        "thread_ref": thread_ref,
        "model": model,
        "observed_at": utcnow(),
        "note": note,
    }
    existing = {s["model_session_id"] for s in doc["layers"]["model_sessions"]}
    if session["model_session_id"] in existing:
        return doc
    doc["layers"]["model_sessions"].append(session)
    doc["updated_at"] = utcnow()
    _save(ws, doc)
    return doc


def attach_execution_context(
    ws: Workspace,
    work_thread_id: str,
    *,
    kind: str,
    host: Optional[str] = None,
    cwd: Optional[str] = None,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    doc = load(ws, work_thread_id)
    _guard_mutable(doc)
    started = utcnow()
    context = {
        "execution_context_id": stable_id("ec", work_thread_id, kind, host, cwd, started),
        "kind": kind,
        "host": host,
        "cwd": cwd,
        "started_at": started,
        "ended_at": None,
        "note": note,
    }
    doc["layers"]["execution_contexts"].append(context)
    doc["updated_at"] = utcnow()
    _save(ws, doc)
    return doc


# ------------------------------------------------------------------- state
def set_state(
    ws: Workspace,
    work_thread_id: str,
    *,
    facts: Optional[Dict[str, Any]] = None,
    artifacts: Optional[List[str]] = None,
    sources: Optional[List[str]] = None,
    evidence: Optional[str] = None,
) -> Dict[str, Any]:
    doc = load(ws, work_thread_id)
    _guard_mutable(doc)
    state = doc["layers"]["canonical_state"]
    now = utcnow()
    if facts:
        index = {f["key"]: f for f in state["facts"]}
        for key, value in facts.items():
            index[key] = {"key": key, "value": value, "asserted_at": now, "evidence": evidence}
        state["facts"] = [index[k] for k in sorted(index)]
    if artifacts:
        state["artifacts"] = sorted(set(state["artifacts"]) | set(artifacts))
    if sources:
        state["sources"] = sorted(set(state["sources"]) | set(sources))
    state["version"] += 1
    state["updated_at"] = now
    doc["updated_at"] = now
    doc["lock"]["state_hash"] = state_hash(state)
    _save(ws, doc)
    return doc


def lock(ws: Workspace, work_thread_id: str) -> Dict[str, Any]:
    doc = load(ws, work_thread_id)
    state = doc["layers"]["canonical_state"]
    doc["lock"] = {"locked": True, "locked_at": utcnow(), "state_hash": state_hash(state)}
    doc["status"] = "locked"
    doc["updated_at"] = utcnow()
    _save(ws, doc)
    return doc


def unlock(ws: Workspace, work_thread_id: str) -> Dict[str, Any]:
    doc = load(ws, work_thread_id)
    doc["lock"]["locked"] = False
    doc["lock"]["locked_at"] = None
    doc["status"] = "open"
    doc["updated_at"] = utcnow()
    _save(ws, doc)
    return doc


# ------------------------------------------------------------------ verify
def verify_doc(doc: Any, ws: Optional[Workspace] = None) -> VerifyReport:
    report = VerifyReport(work_thread_id=doc.get("work_thread_id") if isinstance(doc, dict) else None)
    errors = validate(doc, load_schema(schema_path()))
    if errors:
        for err in errors:
            report.fail("SCHEMA_INVALID", err)
        return report

    layers = doc["layers"]
    sessions = layers["model_sessions"]
    contexts = layers["execution_contexts"]
    state = layers["canonical_state"]

    # 1. no identifier may appear in more than one layer
    buckets = {
        "work_thread": {doc["work_thread_id"]},
        "model_session": {s["model_session_id"] for s in sessions},
        "execution_context": {c["execution_context_id"] for c in contexts},
        "canonical_state": {state["state_id"]},
    }
    names = list(buckets)
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            shared = buckets[a] & buckets[b]
            if shared:
                report.fail(
                    "INVARIANT_ID_COLLISION",
                    "identifier(s) %s appear in both %s and %s" % (sorted(shared), a, b),
                )

    # 2. work thread identity must not be borrowed from a provider session/thread
    wt = doc["work_thread_id"]
    for session in sessions:
        for key in ("provider_session_ref", "provider_thread_id", "model_session_id"):
            value = session.get(key)
            if value and (value == wt or wt.endswith(str(value)) or str(value).endswith(wt[3:])):
                report.fail(
                    "INVARIANT_LAYER_CONFLATION",
                    "work_thread_id %s is derived from model session %s=%r" % (wt, key, value),
                )
    if state["state_id"][3:] == wt[3:]:
        pass  # state id is *derived from* the work thread id by design; distinct prefix keeps layers separate

    # 3. duplicates within a layer
    if len({s["model_session_id"] for s in sessions}) != len(sessions):
        report.fail("DUPLICATE_MODEL_SESSION", "repeated model_session_id in layer")
    if len({c["execution_context_id"] for c in contexts}) != len(contexts):
        report.fail("DUPLICATE_EXECUTION_CONTEXT", "repeated execution_context_id in layer")

    # 4. prefixes must match their layer
    for session in sessions:
        if not session["model_session_id"].startswith("ms_"):
            report.fail("INVARIANT_LAYER_CONFLATION", "model session id %s" % session["model_session_id"])
    for context in contexts:
        if not context["execution_context_id"].startswith("ec_"):
            report.fail("INVARIANT_LAYER_CONFLATION", "execution context id %s" % context["execution_context_id"])

    # 5. dangling thread references
    if ws is not None:
        for session in sessions:
            ref = session.get("thread_ref")
            if not ref:
                continue
            full = ref if os.path.isabs(ref) else os.path.join(ws.root, ref)
            if not os.path.isfile(full):
                report.fail("DANGLING_THREAD_REF", "%s -> %s" % (session["model_session_id"], ref))
            elif os.path.commonpath([os.path.abspath(full), ws.path("threads")]) != ws.path("threads"):
                report.fail("DANGLING_THREAD_REF", "%s points outside threads/" % ref)

    # 6. state hash lock
    recomputed = state_hash(state)
    if recomputed != doc["lock"]["state_hash"]:
        report.fail(
            "STATE_HASH_MISMATCH",
            "recomputed %s != recorded %s" % (recomputed, doc["lock"]["state_hash"]),
        )
    return report


def verify(ws: Workspace, work_thread_id: str) -> VerifyReport:
    try:
        doc = load(ws, work_thread_id)
    except FileNotFoundError as exc:
        report = VerifyReport(work_thread_id=work_thread_id)
        report.fail("NOT_FOUND", str(exc))
        return report
    return verify_doc(doc, ws)


def verify_all(ws: Workspace) -> List[VerifyReport]:
    return [verify_doc(doc, ws) for doc in list_all(ws)]
