"""Source harvester: dedup on content, never on provenance."""

from __future__ import annotations

import os

from .base import REPO, WorkspaceCase

from platformula import harvest, ingest
from platformula.schema import load_schema, validate
from platformula.util import iter_jsonl

EDGE_SCHEMA = os.path.join(REPO, "protocols", "sources", "discovery-edge.schema.json")
SOURCE_SCHEMA = os.path.join(REPO, "protocols", "sources", "source-record.schema.json")


class TestHarvest(WorkspaceCase):
    def harvest_fixtures(self):
        self.stage_fixtures()
        ingest.run(self.ws)
        return harvest.run(self.ws)

    def test_three_files_are_written_and_valid(self):
        summary = self.harvest_fixtures()
        for path in (self.ws.urls_jsonl, self.ws.citations_jsonl, self.ws.sources_jsonl):
            self.assertTrue(os.path.isfile(path), path)

        edge_schema = load_schema(EDGE_SCHEMA)
        for path in (self.ws.urls_jsonl, self.ws.citations_jsonl):
            for record in iter_jsonl(path):
                self.assertEqual(validate(record, edge_schema), [], record)

        source_schema = load_schema(SOURCE_SCHEMA)
        records = list(iter_jsonl(self.ws.sources_jsonl))
        self.assertTrue(records)
        for record in records:
            self.assertEqual(validate(record, source_schema), [], record)

        self.assertEqual(summary["sources"], len(records))
        self.assertGreater(summary["url_edges"], 0)
        self.assertGreater(summary["citation_edges"], 0)

    def test_required_fields_present_on_every_record(self):
        self.harvest_fixtures()
        required = [
            "url", "canonical_url", "provider", "thread", "source", "discovered_at",
            "discovered_from", "opened", "captured", "content_hash", "status",
        ]
        for path in (self.ws.urls_jsonl, self.ws.citations_jsonl, self.ws.sources_jsonl):
            for record in iter_jsonl(path):
                for key in required:
                    self.assertIn(key, record, "%s missing %s" % (path, key))
                self.assertEqual(record["content_hash_kind"], "canonical_url_sha256")
                self.assertFalse(record["opened"])
                self.assertFalse(record["captured"])
                self.assertEqual(record["status"], "discovered")

    def test_duplicates_collapse_but_every_edge_is_retained(self):
        self.harvest_fixtures()
        records = {r["canonical_url"]: r for r in iter_jsonl(self.ws.sources_jsonl)}
        # sqlite URL appears in: openai user msg (x2 raw forms), openai assistant msg,
        # openai citation metadata, anthropic user msg -> one record, many edges.
        sqlite = records["https://sqlite.org/fasterthanfs.html"]
        self.assertGreaterEqual(sqlite["discovery_count"], 4)
        self.assertEqual(sqlite["discovery_count"], len(sqlite["provenance_edges"]))
        edge_ids = [e["edge_id"] for e in sqlite["provenance_edges"]]
        self.assertEqual(len(edge_ids), len(set(edge_ids)), "edges must be distinct")
        threads = {e["thread"] for e in sqlite["provenance_edges"]}
        self.assertGreaterEqual(len(threads), 2, "the same URL from two threads keeps both edges")
        raw_forms = {e["url"] for e in sqlite["provenance_edges"]}
        self.assertIn("https://www.sqlite.org/fasterthanfs.html?utm_source=news", raw_forms)
        self.assertIn("https://sqlite.org/fasterthanfs.html", raw_forms)
        for edge in sqlite["provenance_edges"]:
            self.assertTrue(edge["discovered_from"])
            self.assertTrue(edge["pointer"] or edge["source"])

        generic = records["https://example.org/a"]
        self.assertGreaterEqual(generic["discovery_count"], 2)

    def test_reharvest_is_idempotent(self):
        first = self.harvest_fixtures()
        second = harvest.run(self.ws)
        self.assertEqual(first["url_edges"], second["url_edges"])
        self.assertEqual(first["citation_edges"], second["citation_edges"])
        self.assertEqual(first["sources"], second["sources"])
        self.assertEqual(first["provenance_edges"], second["provenance_edges"])

    def test_citation_kinds_are_preserved(self):
        self.harvest_fixtures()
        kinds = {r["kind"] for r in iter_jsonl(self.ws.citations_jsonl)}
        self.assertTrue({"citation", "web_source"} & kinds)
        merkle = [r for r in iter_jsonl(self.ws.sources_jsonl) if "Merkle_tree" in r["canonical_url"]]
        self.assertEqual(len(merkle), 1)
        self.assertGreaterEqual(merkle[0]["discovery_count"], 2)
