#!/usr/bin/env python3
"""Emit JSON Schema for the shared hub contracts.

The Python models in `hub/contracts.py` are the source of truth. Other clients
— the authoritative native Kotlin/Compose control plane, and later the
subordinate desktop and web clients — generate their own types from the schema
this writes, so no one hand-copies a shape and drifts.

    python scripts/export_hub_schema.py [output_dir]

Defaults to writing ../contracts/hub-schema.json relative to the repo root.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from hub.versioning import schema_document  # noqa: E402


def build() -> dict:
    """The contract document. Defined in hub/versioning.py so the exported file
    and the runtime fingerprint can never drift apart."""
    return schema_document()


def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else \
        Path(__file__).resolve().parents[2] / "contracts"
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / "hub-schema.json"
    target.write_text(json.dumps(build(), indent=2, sort_keys=True) + "\n")
    print(f"wrote {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
