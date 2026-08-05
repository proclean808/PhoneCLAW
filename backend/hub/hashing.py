"""Canonical hashing shared by contracts, approvals and evidence.

Split into its own module so the approval envelope can be referenced from
`contracts.py` without a circular import through `normalization.py`.

Canonical form is JSON with sorted keys and no insignificant whitespace, so the
same logical value hashes identically across processes, languages and Python
versions — which is what makes a hash usable as an approval binding.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


def sha256_of(value: Any) -> str:
    return "sha256:" + hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


__all__ = ["canonical_json", "sha256_of"]
