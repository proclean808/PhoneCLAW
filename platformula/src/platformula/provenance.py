"""Provenance records. Every extracted object carries one; nothing is anonymous."""

from __future__ import annotations

from typing import Any, Dict, Optional

from . import __version__
from .util import stable_id, utcnow

EXTRACTOR = "pla-ingest-ai"


def make(
    source_file: str,
    source_sha256: str,
    *,
    source_member: Optional[str] = None,
    source_pointer: Optional[str] = None,
    provider: Optional[str] = None,
    extracted_at: Optional[str] = None,
    extractor: str = EXTRACTOR,
    donor_id: Optional[str] = None,
) -> Dict[str, Any]:
    return {
        "source_file": source_file,
        "source_sha256": source_sha256,
        "source_member": source_member,
        "source_pointer": source_pointer,
        "provider": provider,
        "extracted_at": extracted_at or utcnow(),
        "extractor": extractor,
        "extractor_version": __version__,
        "donor_id": donor_id,
    }


def child(parent: Dict[str, Any], *, pointer: Optional[str] = None, **overrides: Any) -> Dict[str, Any]:
    """Derive provenance for a nested object, keeping the origin edge intact."""
    out = dict(parent)
    if pointer is not None:
        out["source_pointer"] = pointer
    out.update(overrides)
    return out


def donor_id(source_sha256: str) -> str:
    return stable_id("donor", source_sha256)
