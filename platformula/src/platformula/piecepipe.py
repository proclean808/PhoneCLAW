"""PiecePipe — pack / inspect / verify / unpack. Verification is fail-closed.

Chain rule (protocols/piecepipe/PIECEPIPE.md):
    chain_hash[i] = sha256( prev_chain_hash_hex + ":" + sha256(piece_i) )
with prev_chain_hash[0] = genesis = "0" * 64.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from . import __version__
from .schema import load_schema, validate
from .util import ZERO_HASH, atomic_write_bytes, ensure_dir, read_json, sha256_bytes, sha256_file, stable_id, utcnow, write_json

MANIFEST_NAME = "manifest.json"
PIECE_DIR = "pieces"
PIECE_RE = re.compile(r"^pieces/(\d{6})\.piece$")
DEFAULT_PIECE_SIZE = 1024 * 1024
PACKER = "pla-piecepipe"


def chain_step(prev_hash: str, piece_hash: str) -> str:
    return sha256_bytes(("%s:%s" % (prev_hash, piece_hash)).encode("ascii"))


def manifest_schema_path() -> str:
    from .config import contract_dir

    return contract_dir("protocols", "piecepipe", "piecepipe.manifest.schema.json")


@dataclass
class Failure:
    code: str
    detail: str
    index: Optional[int] = None

    def as_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "detail": self.detail, "index": self.index}


@dataclass
class VerifyReport:
    pipe: str
    ok: bool = True
    failures: List[Failure] = field(default_factory=list)
    piece_count: int = 0
    checked_at: str = field(default_factory=utcnow)
    final_chain_hash: Optional[str] = None
    source_sha256: Optional[str] = None

    def fail(self, code: str, detail: str, index: Optional[int] = None) -> None:
        self.ok = False
        self.failures.append(Failure(code, detail, index))

    def as_dict(self) -> Dict[str, Any]:
        return {
            "schema": "piecepipe.verify-report/v1",
            "pipe": self.pipe,
            "ok": self.ok,
            "checked_at": self.checked_at,
            "piece_count": self.piece_count,
            "final_chain_hash": self.final_chain_hash,
            "source_sha256": self.source_sha256,
            "failures": [f.as_dict() for f in self.failures],
        }


# --------------------------------------------------------------------- pack
def pack(
    source_path: str,
    pipe_dir: str,
    *,
    piece_size: int = DEFAULT_PIECE_SIZE,
    label: Optional[str] = None,
    work_thread_id: Optional[str] = None,
    donor_id: Optional[str] = None,
) -> Dict[str, Any]:
    if piece_size < 1:
        raise ValueError("piece_size must be >= 1")
    if not os.path.isfile(source_path):
        raise FileNotFoundError(source_path)
    ensure_dir(os.path.join(pipe_dir, PIECE_DIR))

    source_sha = sha256_file(source_path)
    size = os.path.getsize(source_path)
    pieces: List[Dict[str, Any]] = []
    prev = ZERO_HASH
    with open(source_path, "rb") as fh:
        index = 0
        while True:
            block = fh.read(piece_size)
            if not block:
                break
            digest = sha256_bytes(block)
            chain = chain_step(prev, digest)
            rel = "%s/%06d.piece" % (PIECE_DIR, index)
            atomic_write_bytes(os.path.join(pipe_dir, rel), block)
            pieces.append(
                {
                    "index": index,
                    "path": rel,
                    "size": len(block),
                    "sha256": digest,
                    "prev_hash": prev,
                    "chain_hash": chain,
                }
            )
            prev = chain
            index += 1

    manifest = {
        "schema": "piecepipe.manifest/v1",
        "pipe_id": stable_id("pipe", source_sha, piece_size, os.path.basename(source_path)),
        "created_at": utcnow(),
        "label": label,
        "chain_algorithm": "sha256-prev-chain/v1",
        "piece_algorithm": "sha256",
        "genesis": ZERO_HASH,
        "piece_size": piece_size,
        "piece_count": len(pieces),
        "source": {
            "name": os.path.basename(source_path),
            "size": size,
            "sha256": source_sha,
            "origin_path": os.path.abspath(source_path),
            "mime": None,
        },
        "pieces": pieces,
        "final_chain_hash": prev,
        "provenance": {
            "packed_at": utcnow(),
            "packer": PACKER,
            "packer_version": __version__,
            "host": os.uname().nodename,
            "work_thread_id": work_thread_id,
            "donor_id": donor_id,
        },
    }
    errors = validate(manifest, load_schema(manifest_schema_path()))
    if errors:
        raise ValueError("packed manifest failed its own schema: %s" % "; ".join(errors))
    write_json(os.path.join(pipe_dir, MANIFEST_NAME), manifest)
    return manifest


# ------------------------------------------------------------------ inspect
def inspect(pipe_dir: str) -> Dict[str, Any]:
    manifest = read_json(os.path.join(pipe_dir, MANIFEST_NAME))
    if manifest is None:
        raise FileNotFoundError(os.path.join(pipe_dir, MANIFEST_NAME))
    on_disk = sorted(
        name for name in os.listdir(os.path.join(pipe_dir, PIECE_DIR))
        if name.endswith(".piece")
    ) if os.path.isdir(os.path.join(pipe_dir, PIECE_DIR)) else []
    return {
        "schema": "piecepipe.inspect/v1",
        "pipe": os.path.abspath(pipe_dir),
        "pipe_id": manifest.get("pipe_id"),
        "created_at": manifest.get("created_at"),
        "label": manifest.get("label"),
        "chain_algorithm": manifest.get("chain_algorithm"),
        "piece_size": manifest.get("piece_size"),
        "piece_count": manifest.get("piece_count"),
        "pieces_on_disk": len(on_disk),
        "source": manifest.get("source"),
        "final_chain_hash": manifest.get("final_chain_hash"),
        "provenance": manifest.get("provenance"),
        "pieces": [
            {"index": p["index"], "size": p["size"], "sha256": p["sha256"], "chain_hash": p["chain_hash"]}
            for p in manifest.get("pieces", [])
        ],
    }


# ------------------------------------------------------------------- verify
def verify(pipe_dir: str, *, reassemble: bool = True) -> VerifyReport:
    report = VerifyReport(pipe=os.path.abspath(pipe_dir))
    manifest_path = os.path.join(pipe_dir, MANIFEST_NAME)
    if not os.path.isfile(manifest_path):
        report.fail("MANIFEST_MISSING", manifest_path)
        return report
    try:
        manifest = read_json(manifest_path)
    except ValueError as exc:
        report.fail("MANIFEST_UNREADABLE", str(exc))
        return report
    if not isinstance(manifest, dict):
        report.fail("MANIFEST_UNREADABLE", "manifest is not an object")
        return report

    errors = validate(manifest, load_schema(manifest_schema_path()))
    if errors:
        for err in errors:
            report.fail("MANIFEST_SCHEMA_INVALID", err)
        return report

    pieces = manifest["pieces"]
    report.piece_count = len(pieces)
    report.source_sha256 = manifest["source"]["sha256"]

    if manifest["piece_count"] != len(pieces):
        report.fail(
            "PIECE_COUNT_MISMATCH",
            "manifest declares %d pieces, lists %d" % (manifest["piece_count"], len(pieces)),
        )

    # ordering: strictly 0..n-1 ascending, path must agree with index
    for position, piece in enumerate(pieces):
        if piece["index"] != position:
            report.fail(
                "BAD_ORDERING",
                "piece at position %d declares index %d" % (position, piece["index"]),
                piece["index"],
            )
        match = PIECE_RE.match(piece["path"])
        if not match:
            report.fail("BAD_ORDERING", "malformed piece path %r" % piece["path"], piece["index"])
        elif int(match.group(1)) != piece["index"]:
            report.fail(
                "BAD_ORDERING",
                "path %s does not match index %d" % (piece["path"], piece["index"]),
                piece["index"],
            )

    prev = manifest["genesis"]
    blobs: List[bytes] = []
    for piece in pieces:
        path = os.path.join(pipe_dir, piece["path"])
        if not os.path.isfile(path):
            report.fail("PIECE_MISSING", path, piece["index"])
            prev = piece["chain_hash"]
            continue
        with open(path, "rb") as fh:
            data = fh.read()
        if len(data) != piece["size"]:
            report.fail(
                "PIECE_SIZE_MISMATCH",
                "%s: on-disk %d != manifest %d" % (piece["path"], len(data), piece["size"]),
                piece["index"],
            )
        digest = sha256_bytes(data)
        if digest != piece["sha256"]:
            report.fail(
                "PIECE_HASH_MISMATCH",
                "%s: sha256 %s != manifest %s" % (piece["path"], digest, piece["sha256"]),
                piece["index"],
            )
        if piece["prev_hash"] != prev:
            report.fail(
                "PREV_HASH_BROKEN",
                "piece %d prev_hash %s != expected %s" % (piece["index"], piece["prev_hash"], prev),
                piece["index"],
            )
        expected_chain = chain_step(piece["prev_hash"], piece["sha256"])
        if expected_chain != piece["chain_hash"]:
            report.fail(
                "CHAIN_HASH_BROKEN",
                "piece %d chain_hash %s != recomputed %s" % (piece["index"], piece["chain_hash"], expected_chain),
                piece["index"],
            )
        prev = piece["chain_hash"]
        if reassemble:
            blobs.append(data)

    if prev != manifest["final_chain_hash"]:
        report.fail(
            "FINAL_CHAIN_MISMATCH",
            "walked chain ends at %s, manifest says %s" % (prev, manifest["final_chain_hash"]),
        )
    report.final_chain_hash = manifest["final_chain_hash"]

    piece_dir = os.path.join(pipe_dir, PIECE_DIR)
    if os.path.isdir(piece_dir):
        listed = {p["path"] for p in pieces}
        for name in sorted(os.listdir(piece_dir)):
            rel = "%s/%s" % (PIECE_DIR, name)
            if name.endswith(".piece") and rel not in listed:
                report.fail("EXTRA_PIECE_FILE", rel)

    if reassemble and report.ok:
        data = b"".join(blobs)
        digest = sha256_bytes(data)
        if digest != manifest["source"]["sha256"]:
            report.fail(
                "SOURCE_HASH_MISMATCH",
                "reassembled sha256 %s != manifest %s" % (digest, manifest["source"]["sha256"]),
            )
        if len(data) != manifest["source"]["size"]:
            report.fail(
                "SOURCE_HASH_MISMATCH",
                "reassembled size %d != manifest %d" % (len(data), manifest["source"]["size"]),
            )
    return report


# ------------------------------------------------------------------- unpack
def unpack(pipe_dir: str, out_path: str) -> Dict[str, Any]:
    """Verify first; refuse to emit anything when verification fails."""
    report = verify(pipe_dir, reassemble=True)
    if not report.ok:
        return {"ok": False, "written": None, "report": report.as_dict()}
    manifest = read_json(os.path.join(pipe_dir, MANIFEST_NAME))
    buf = bytearray()
    for piece in manifest["pieces"]:
        with open(os.path.join(pipe_dir, piece["path"]), "rb") as fh:
            buf += fh.read()
    data = bytes(buf)
    digest = sha256_bytes(data)
    if digest != manifest["source"]["sha256"]:
        report.fail("SOURCE_HASH_MISMATCH", "post-read sha256 %s" % digest)
        return {"ok": False, "written": None, "report": report.as_dict()}
    atomic_write_bytes(out_path, data)
    return {
        "ok": True,
        "written": os.path.abspath(out_path),
        "bytes": len(data),
        "sha256": digest,
        "report": report.as_dict(),
    }
