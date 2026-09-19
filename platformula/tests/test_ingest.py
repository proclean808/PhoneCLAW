"""Ingest fixture test: normalization, provenance, non-destruction, idempotency."""

from __future__ import annotations

import os
import zipfile

from .base import FIXTURES, REPO, WorkspaceCase

from platformula import ingest
from platformula.schema import load_schema, validate
from platformula.util import iter_jsonl, read_json, sha256_file


THREAD_SCHEMA = os.path.join(REPO, "protocols", "thread", "thread.schema.json")


class TestIngest(WorkspaceCase):
    def test_ingest_fixtures_produces_normalized_threads(self):
        self.stage_fixtures()
        result = ingest.run(self.ws)
        payload = result.as_dict()
        self.assertEqual(payload["errors"], [])
        self.assertEqual(payload["inputs_seen"], 4)
        self.assertEqual(payload["inputs_ingested"], 4)
        # openai(1) + anthropic(1) + jsonl(2) + markdown(1)
        self.assertEqual(payload["thread_count"], 5)

        schema = load_schema(THREAD_SCHEMA)
        providers = set()
        for provider_dir in os.listdir(self.ws.path("threads")):
            for name in os.listdir(self.ws.path("threads", provider_dir)):
                doc = read_json(self.ws.path("threads", provider_dir, name))
                self.assertEqual(validate(doc, schema), [], "%s/%s" % (provider_dir, name))
                providers.add(doc["provider"])
                prov = doc["provenance"]
                self.assertRegex(prov["source_sha256"], r"^[0-9a-f]{64}$")
                self.assertTrue(prov["extracted_at"])
                for message in doc["messages"]:
                    self.assertTrue(message["provenance"]["source_sha256"])
                    self.assertTrue(message["provenance"]["source_pointer"])
        self.assertEqual(providers, {"openai", "anthropic", "generic", "markdown"})

    def test_openai_thread_details(self):
        self.stage_fixtures(["openai-export.json"])
        ingest.run(self.ws)
        path = [
            os.path.join(self.ws.path("threads", "openai"), n)
            for n in os.listdir(self.ws.path("threads", "openai"))
        ][0]
        doc = read_json(path)
        self.assertEqual(doc["provider_thread_id"], "conv-openai-0001")
        self.assertEqual(doc["title"], "Platformula persistence design")
        self.assertEqual(doc["created_at"], "2024-09-10T20:26:40Z")  # epoch 1726000000
        self.assertEqual([m["role"] for m in doc["messages"]], ["user", "assistant"])
        self.assertEqual(doc["messages"][1]["model"], "gpt-4o")
        self.assertEqual(doc["project"], {"id": "proj-001", "name": "Platformula"})
        self.assertGreaterEqual(doc["counts"]["urls"], 2)
        self.assertGreaterEqual(doc["counts"]["citations"], 1)
        self.assertGreaterEqual(doc["counts"]["web_sources"], 1)
        self.assertEqual(doc["counts"]["artifacts"], 1)
        artifact = doc["artifacts"][0]
        self.assertEqual(artifact["language"], "python")
        blob = os.path.join(self.ws.root, artifact["stored_path"])
        self.assertTrue(os.path.isfile(blob))
        with open(blob, encoding="utf-8") as fh:
            self.assertIn("def chunks", fh.read())

    def test_anthropic_attachment_becomes_file_with_blob(self):
        self.stage_fixtures(["anthropic-export.json"])
        ingest.run(self.ws)
        name = os.listdir(self.ws.path("threads", "anthropic"))[0]
        doc = read_json(self.ws.path("threads", "anthropic", name))
        self.assertEqual(len(doc["files"]), 1)
        file_rec = doc["files"][0]
        self.assertEqual(file_rec["name"], "notes.md")
        self.assertTrue(file_rec["content_sha256"])
        self.assertTrue(os.path.isfile(os.path.join(self.ws.root, file_rec["stored_path"])))
        self.assertEqual(doc["project"], {"id": "proj-002", "name": "Platformula"})

    def test_zip_input_is_walked_and_original_untouched(self):
        incoming = self.ws.path("incoming")
        zip_path = os.path.join(incoming, "export-bundle.zip")
        with zipfile.ZipFile(zip_path, "w") as zf:
            zf.write(os.path.join(FIXTURES, "openai-export.json"), "chatgpt/conversations.json")
            zf.write(os.path.join(FIXTURES, "transcript.md"), "notes/transcript.md")
        before = sha256_file(zip_path)
        result = ingest.run(self.ws)
        self.assertEqual(result.as_dict()["errors"], [])
        self.assertEqual(result.as_dict()["thread_count"], 2)
        self.assertEqual(sha256_file(zip_path), before, "the original archive was modified")

    def test_originals_are_never_modified_or_removed(self):
        self.stage_fixtures()
        incoming = self.ws.path("incoming")
        before = {n: sha256_file(os.path.join(incoming, n)) for n in sorted(os.listdir(incoming))}
        ingest.run(self.ws)
        after = {n: sha256_file(os.path.join(incoming, n)) for n in sorted(os.listdir(incoming))}
        self.assertEqual(before, after)
        for record in iter_jsonl(self.ws.ingest_manifest):
            self.assertTrue(record["original_verified_unchanged"])

    def test_reingest_is_idempotent(self):
        self.stage_fixtures()
        first = ingest.run(self.ws).as_dict()
        second = ingest.run(self.ws).as_dict()
        self.assertEqual(second["inputs_ingested"], 0)
        self.assertEqual(len(second["inputs_skipped"]), first["inputs_seen"])

        forced = ingest.run(self.ws, force=True).as_dict()
        self.assertEqual(forced["inputs_ingested"], first["inputs_seen"])
        self.assertEqual(set(forced["threads"]), set(first["threads"]), "thread ids must be stable")
        total = sum(
            len(os.listdir(self.ws.path("threads", d))) for d in os.listdir(self.ws.path("threads"))
        )
        self.assertEqual(total, first["thread_count"], "re-ingest must not fork thread files")

    def test_unparseable_input_is_reported_not_swallowed(self):
        bad = os.path.join(self.ws.path("incoming"), "broken.json")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        result = ingest.run(self.ws).as_dict()
        self.assertEqual(len(result["errors"]), 1)
        self.assertIn("broken.json", result["errors"][0]["path"])
