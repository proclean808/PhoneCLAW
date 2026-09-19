"""PiecePipe: round trip plus every fail-closed rejection path."""

from __future__ import annotations

import json
import os

from .base import WorkspaceCase

from platformula import piecepipe
from platformula.util import read_json, sha256_file, write_json


class TestPiecePipe(WorkspaceCase):
    def make_source(self, size: int = 5000, name: str = "payload.bin") -> str:
        path = os.path.join(self.tmp, name)
        with open(path, "wb") as fh:
            fh.write(bytes((i * 7 + 11) % 256 for i in range(size)))
        return path

    def pack(self, **kwargs):
        source = kwargs.pop("source", None) or self.make_source()
        pipe = os.path.join(self.ws.path("piecepipe"), kwargs.pop("name", "pipe-a"))
        manifest = piecepipe.pack(source, pipe, piece_size=kwargs.pop("piece_size", 1024), **kwargs)
        return source, pipe, manifest

    # ------------------------------------------------------------- happy path
    def test_pack_inspect_verify_unpack_round_trip(self):
        source, pipe, manifest = self.pack()
        self.assertEqual(manifest["piece_count"], 5)
        self.assertEqual(manifest["pieces"][0]["prev_hash"], "0" * 64)
        for i in range(1, manifest["piece_count"]):
            self.assertEqual(manifest["pieces"][i]["prev_hash"], manifest["pieces"][i - 1]["chain_hash"])
        self.assertEqual(manifest["final_chain_hash"], manifest["pieces"][-1]["chain_hash"])

        info = piecepipe.inspect(pipe)
        self.assertEqual(info["pieces_on_disk"], 5)
        self.assertEqual(info["source"]["sha256"], sha256_file(source))

        report = piecepipe.verify(pipe)
        self.assertTrue(report.ok, report.as_dict())

        out = os.path.join(self.tmp, "restored.bin")
        result = piecepipe.unpack(pipe, out)
        self.assertTrue(result["ok"])
        self.assertEqual(sha256_file(out), sha256_file(source))

    def test_empty_source_packs_to_genesis_chain(self):
        source = os.path.join(self.tmp, "empty.bin")
        open(source, "wb").close()
        _s, pipe, manifest = self.pack(source=source, name="pipe-empty")
        self.assertEqual(manifest["piece_count"], 0)
        self.assertEqual(manifest["final_chain_hash"], "0" * 64)
        self.assertTrue(piecepipe.verify(pipe).ok)

    # ----------------------------------------------------------- fail closed
    def codes(self, pipe):
        report = piecepipe.verify(pipe)
        return report.ok, [f.code for f in report.failures]

    def test_missing_piece_is_rejected(self):
        _s, pipe, manifest = self.pack(name="pipe-missing")
        os.unlink(os.path.join(pipe, manifest["pieces"][2]["path"]))
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PIECE_MISSING", codes)

    def test_hash_mismatch_is_rejected(self):
        _s, pipe, manifest = self.pack(name="pipe-corrupt")
        target = os.path.join(pipe, manifest["pieces"][1]["path"])
        with open(target, "rb") as fh:
            data = bytearray(fh.read())
        data[0] ^= 0xFF
        with open(target, "wb") as fh:
            fh.write(bytes(data))
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PIECE_HASH_MISMATCH", codes)

    def test_corrupted_piece_refuses_unpack_and_writes_nothing(self):
        _s, pipe, manifest = self.pack(name="pipe-corrupt2")
        target = os.path.join(pipe, manifest["pieces"][0]["path"])
        with open(target, "r+b") as fh:
            fh.write(b"\x00")
        out = os.path.join(self.tmp, "should-not-exist.bin")
        result = piecepipe.unpack(pipe, out)
        self.assertFalse(result["ok"])
        self.assertIsNone(result["written"])
        self.assertFalse(os.path.exists(out))
        self.assertIn("PIECE_HASH_MISMATCH", [f["code"] for f in result["report"]["failures"]])

    def test_bad_ordering_is_rejected(self):
        _s, pipe, manifest = self.pack(name="pipe-order")
        manifest_path = os.path.join(pipe, "manifest.json")
        doc = read_json(manifest_path)
        doc["pieces"][1], doc["pieces"][2] = doc["pieces"][2], doc["pieces"][1]
        write_json(manifest_path, doc)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("BAD_ORDERING", codes)

    def test_broken_previous_piece_hash_is_rejected(self):
        _s, pipe, _m = self.pack(name="pipe-prev")
        manifest_path = os.path.join(pipe, "manifest.json")
        doc = read_json(manifest_path)
        doc["pieces"][3]["prev_hash"] = "f" * 64
        write_json(manifest_path, doc)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PREV_HASH_BROKEN", codes)

    def test_rewritten_chain_still_fails_on_final_hash(self):
        """Re-chaining from a tampered prev_hash must not produce a clean pipe."""
        _s, pipe, _m = self.pack(name="pipe-rechain")
        manifest_path = os.path.join(pipe, "manifest.json")
        doc = read_json(manifest_path)
        prev = "a" * 64
        for piece in doc["pieces"]:
            piece["prev_hash"] = prev
            piece["chain_hash"] = piecepipe.chain_step(prev, piece["sha256"])
            prev = piece["chain_hash"]
        write_json(manifest_path, doc)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PREV_HASH_BROKEN", codes)
        self.assertIn("FINAL_CHAIN_MISMATCH", codes)

    def test_piece_count_mismatch_is_rejected(self):
        _s, pipe, _m = self.pack(name="pipe-count")
        manifest_path = os.path.join(pipe, "manifest.json")
        doc = read_json(manifest_path)
        doc["piece_count"] = 99
        write_json(manifest_path, doc)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PIECE_COUNT_MISMATCH", codes)

    def test_extra_piece_file_is_rejected(self):
        _s, pipe, _m = self.pack(name="pipe-extra")
        with open(os.path.join(pipe, "pieces", "000099.piece"), "wb") as fh:
            fh.write(b"stowaway")
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("EXTRA_PIECE_FILE", codes)

    def test_schema_invalid_manifest_is_rejected(self):
        _s, pipe, _m = self.pack(name="pipe-schema")
        manifest_path = os.path.join(pipe, "manifest.json")
        doc = read_json(manifest_path)
        del doc["final_chain_hash"]
        write_json(manifest_path, doc)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("MANIFEST_SCHEMA_INVALID", codes)

    def test_missing_manifest_is_rejected(self):
        pipe = os.path.join(self.ws.path("piecepipe"), "pipe-bare")
        os.makedirs(pipe)
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("MANIFEST_MISSING", codes)

    def test_truncated_piece_is_rejected(self):
        _s, pipe, manifest = self.pack(name="pipe-trunc")
        target = os.path.join(pipe, manifest["pieces"][0]["path"])
        with open(target, "rb") as fh:
            data = fh.read()
        with open(target, "wb") as fh:
            fh.write(data[:-10])
        ok, codes = self.codes(pipe)
        self.assertFalse(ok)
        self.assertIn("PIECE_SIZE_MISMATCH", codes)
        self.assertIn("PIECE_HASH_MISMATCH", codes)
