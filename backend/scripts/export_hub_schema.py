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

from hub.contracts import (  # noqa: E402
    CommandEnvelope,
    HubCommand,
    HubEvent,
    ModelRef,
    Provenance,
    SourceReference,
)

MODELS = {
    "HubCommand": HubCommand,
    "HubEvent": HubEvent,
    "CommandEnvelope": CommandEnvelope,
    "ModelRef": ModelRef,
    "Provenance": Provenance,
    "SourceReference": SourceReference,
}


def build() -> dict:
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "PlatFormula.ONE command hub contracts",
        "description": (
            "Generated from backend/hub/contracts.py — do not edit by hand. "
            "See adrs/0001-multi-chat-command-hub.md."
        ),
        "$defs": {name: model.model_json_schema(ref_template="#/$defs/{model}")
                  for name, model in MODELS.items()},
    }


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
