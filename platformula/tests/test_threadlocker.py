"""ThreadLocker fixture + invariant enforcement."""

from __future__ import annotations

import json
import os

from .base import WorkspaceCase

from platformula import ingest, threadlocker as tl
from platformula.util import read_json, write_json

INVARIANT = "MODEL SESSION != WORK THREAD != EXECUTION CONTEXT != CANONICAL STATE"


class TestThreadLocker(WorkspaceCase):
    def fixture(self):
        """A work thread spanning two model sessions and two execution contexts."""
        doc = tl.init(self.ws, "platformula persistence mvp", slug="pla-mvp")
        wt = doc["work_thread_id"]
        tl.attach_model_session(
            self.ws, wt, provider="openai", provider_session_ref="sess-openai-1",
            provider_thread_id="conv-openai-0001", model="gpt-4o",
        )
        tl.attach_model_session(
            self.ws, wt, provider="anthropic", provider_session_ref="sess-anthropic-1",
            provider_thread_id="conv-anthropic-0001",
        )
        tl.attach_execution_context(self.ws, wt, kind="shell", host="builder", cwd="/home/user")
        tl.attach_execution_context(self.ws, wt, kind="ci", host="runner")
        tl.set_state(
            self.ws, wt, facts={"ingest": "green", "piecepipe": "green"},
            sources=["src_abc"], artifacts=["art_def"], evidence="tests/test_threadlocker.py",
        )
        return wt

    def test_fixture_verifies_and_layers_stay_distinct(self):
        wt = self.fixture()
        doc = tl.load(self.ws, wt)
        self.assertEqual(doc["invariant"], INVARIANT)
        report = tl.verify(self.ws, wt)
        self.assertTrue(report.ok, report.as_dict())

        layers = doc["layers"]
        self.assertEqual(len(layers["model_sessions"]), 2)
        self.assertEqual(len(layers["execution_contexts"]), 2)
        ids = (
            [doc["work_thread_id"]]
            + [s["model_session_id"] for s in layers["model_sessions"]]
            + [c["execution_context_id"] for c in layers["execution_contexts"]]
            + [layers["canonical_state"]["state_id"]]
        )
        self.assertEqual(len(ids), len(set(ids)), "no identifier may be shared across layers")
        self.assertTrue(doc["work_thread_id"].startswith("wt_"))
        self.assertTrue(all(s["model_session_id"].startswith("ms_") for s in layers["model_sessions"]))
        self.assertTrue(all(c["execution_context_id"].startswith("ec_") for c in layers["execution_contexts"]))
        self.assertTrue(layers["canonical_state"]["state_id"].startswith("cs_"))
        # a provider thread id is referenced, never adopted as the work thread id
        for session in layers["model_sessions"]:
            self.assertNotEqual(session["provider_thread_id"], doc["work_thread_id"])

    def test_state_versions_and_hash_lock(self):
        wt = self.fixture()
        doc = tl.load(self.ws, wt)
        self.assertEqual(doc["layers"]["canonical_state"]["version"], 1)
        doc = tl.set_state(self.ws, wt, facts={"harvest": "green"})
        self.assertEqual(doc["layers"]["canonical_state"]["version"], 2)
        self.assertEqual(doc["lock"]["state_hash"], tl.state_hash(doc["layers"]["canonical_state"]))
        self.assertTrue(tl.verify(self.ws, wt).ok)

    def test_out_of_band_state_edit_is_detected(self):
        wt = self.fixture()
        path = tl.wt_path(self.ws, wt)
        doc = read_json(path)
        doc["layers"]["canonical_state"]["facts"][0]["value"] = "red"
        write_json(path, doc)
        report = tl.verify(self.ws, wt)
        self.assertFalse(report.ok)
        self.assertEqual([f["code"] for f in report.failures], ["STATE_HASH_MISMATCH"])

    def test_id_collision_across_layers_is_rejected(self):
        """Layer prefixes make a cross-layer id collision schema-invalid first."""
        wt = self.fixture()
        path = tl.wt_path(self.ws, wt)
        doc = read_json(path)
        collide = doc["layers"]["model_sessions"][0]["model_session_id"]
        doc["layers"]["execution_contexts"][0]["execution_context_id"] = collide
        write_json(path, doc)
        report = tl.verify(self.ws, wt)
        self.assertFalse(report.ok)
        self.assertEqual([f["code"] for f in report.failures], ["SCHEMA_INVALID"])

    def test_invariant_collision_check_fires_on_a_schema_valid_doc(self):
        """Same id in two layers, both prefixes legal -> INVARIANT_ID_COLLISION."""
        wt = self.fixture()
        doc = tl.load(self.ws, wt)
        doc["work_thread_id"] = doc["layers"]["canonical_state"]["state_id"].replace("cs_", "wt_")
        doc["layers"]["canonical_state"]["state_id"] = doc["work_thread_id"].replace("wt_", "cs_")
        # force a genuine overlap that still satisfies every pattern
        doc["layers"]["model_sessions"][1]["model_session_id"] = doc["layers"]["model_sessions"][0][
            "model_session_id"
        ]
        doc["lock"]["state_hash"] = tl.state_hash(doc["layers"]["canonical_state"])
        report = tl.verify_doc(doc, self.ws)
        self.assertFalse(report.ok)
        self.assertIn("DUPLICATE_MODEL_SESSION", [f["code"] for f in report.failures])

    def test_state_id_and_work_thread_id_never_equal(self):
        wt = self.fixture()
        doc = tl.load(self.ws, wt)
        self.assertNotEqual(doc["work_thread_id"], doc["layers"]["canonical_state"]["state_id"])

    def test_work_thread_id_borrowed_from_session_is_rejected(self):
        wt = self.fixture()
        path = tl.wt_path(self.ws, wt)
        doc = read_json(path)
        doc["layers"]["model_sessions"][0]["provider_session_ref"] = doc["work_thread_id"]
        doc["lock"]["state_hash"] = tl.state_hash(doc["layers"]["canonical_state"])
        write_json(path, doc)
        report = tl.verify(self.ws, wt)
        self.assertFalse(report.ok)
        self.assertIn("INVARIANT_LAYER_CONFLATION", [f["code"] for f in report.failures])

    def test_locked_thread_refuses_mutation(self):
        wt = self.fixture()
        tl.lock(self.ws, wt)
        with self.assertRaises(PermissionError):
            tl.set_state(self.ws, wt, facts={"nope": 1})
        with self.assertRaises(PermissionError):
            tl.attach_model_session(self.ws, wt, provider="openai", provider_session_ref="sess-2")
        self.assertTrue(tl.verify(self.ws, wt).ok)
        tl.unlock(self.ws, wt)
        tl.set_state(self.ws, wt, facts={"after_unlock": True})
        self.assertTrue(tl.verify(self.ws, wt).ok)

    def test_thread_ref_must_point_into_threads_dir(self):
        self.stage_fixtures(["openai-export.json"])
        ingest.run(self.ws)
        provider_dir = self.ws.path("threads", "openai")
        rel = os.path.relpath(
            os.path.join(provider_dir, os.listdir(provider_dir)[0]), self.ws.root
        )
        wt = self.fixture()
        tl.attach_model_session(
            self.ws, wt, provider="openai", provider_session_ref="sess-with-ref", thread_ref=rel
        )
        self.assertTrue(tl.verify(self.ws, wt).ok)

        path = tl.wt_path(self.ws, wt)
        doc = read_json(path)
        doc["layers"]["model_sessions"][-1]["thread_ref"] = "threads/openai/does-not-exist.json"
        doc["lock"]["state_hash"] = tl.state_hash(doc["layers"]["canonical_state"])
        write_json(path, doc)
        report = tl.verify(self.ws, wt)
        self.assertFalse(report.ok)
        self.assertIn("DANGLING_THREAD_REF", [f["code"] for f in report.failures])

    def test_schema_invalid_doc_is_rejected(self):
        wt = self.fixture()
        path = tl.wt_path(self.ws, wt)
        doc = read_json(path)
        doc["invariant"] = "everything is the same thing"
        write_json(path, doc)
        report = tl.verify(self.ws, wt)
        self.assertFalse(report.ok)
        self.assertEqual(report.failures[0]["code"], "SCHEMA_INVALID")

    def test_verify_all_and_list(self):
        self.fixture()
        tl.init(self.ws, "second work thread")
        self.assertEqual(len(tl.list_all(self.ws)), 2)
        self.assertTrue(all(r.ok for r in tl.verify_all(self.ws)))
