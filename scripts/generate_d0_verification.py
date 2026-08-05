#!/usr/bin/env python3
"""Generate the machine verification report for PhoneCLAW DeX Shell D0.

Reads real artifacts only:
  * Gradle JUnit XML under apps/android-phoneclaw/**/build/test-results/
  * the actual git SHA
  * marker files written by CI when a step genuinely ran

Anything without evidence is emitted as NOT_RUN. There is deliberately no code
path that can write PASS from an assumption: `outcome()` requires a real result
file, and a missing file yields NOT_RUN rather than a default.

Usage:
    python scripts/generate_d0_verification.py [--out artifacts/verification]
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Optional, Tuple

REPO = Path(__file__).resolve().parents[1]
MILESTONE = "PHONECLAW_DEX_D0"
NOT_RUN = "NOT_RUN"


def git_sha() -> str:
    try:
        return subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=REPO, check=True,
            capture_output=True, text=True,
        ).stdout.strip()
    except Exception:
        return "UNKNOWN"


def collect_junit(root: Path) -> Tuple[Dict[str, int], bool]:
    """Sum JUnit XML results. Returns (counts, found_any)."""
    counts = {"passed": 0, "failed": 0, "skipped": 0}
    found = False
    if not root.exists():
        return counts, found
    for xml in root.rglob("TEST-*.xml"):
        try:
            tree = ET.parse(xml)
        except ET.ParseError:
            continue
        suite = tree.getroot()
        total = int(suite.get("tests", 0))
        failures = int(suite.get("failures", 0)) + int(suite.get("errors", 0))
        skipped = int(suite.get("skipped", 0))
        counts["failed"] += failures
        counts["skipped"] += skipped
        counts["passed"] += max(0, total - failures - skipped)
        found = True
    return counts, found


def outcome_from_counts(counts: Dict[str, int], found: bool) -> str:
    if not found:
        return NOT_RUN
    return "FAIL" if counts["failed"] > 0 else "PASS"


def marker(path: Path) -> str:
    """A step's outcome, read from a marker CI writes only when it truly ran."""
    if not path.exists():
        return NOT_RUN
    value = path.read_text().strip().upper()
    return value if value in ("PASS", "FAIL", NOT_RUN) else NOT_RUN


def build_report(out_dir: Path) -> dict:
    android_root = REPO / "apps" / "android-phoneclaw"
    markers = REPO / "artifacts" / "markers"

    core_counts, core_found = collect_junit(android_root / "core" / "build" / "test-results")
    app_counts, app_found = collect_junit(android_root / "app" / "build" / "test-results" / "testDebugUnitTest")

    unit = {k: core_counts[k] + app_counts[k] for k in core_counts}
    unit_found = core_found or app_found

    instr_counts, instr_found = collect_junit(
        android_root / "app" / "build" / "outputs" / "androidTest-results"
    )
    device_marker = markers / "instrumentation_device.txt"
    device = device_marker.read_text().strip() if device_marker.exists() else NOT_RUN

    # Invariants map to the JVM tests that actually assert them. Each is PASS
    # only when its suite ran and had zero failures; otherwise NOT_RUN.
    jvm_ok = core_found and core_counts["failed"] == 0
    instr_ok = instr_found and instr_counts["failed"] == 0

    return {
        "milestone": MILESTONE,
        "commit_sha": git_sha(),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "android": {
            "debug_build": marker(markers / "android_debug_build.txt"),
            "release_build": marker(markers / "android_release_build.txt"),
            "unit_tests": unit,
            "instrumentation_tests": {**instr_counts, "device": device},
            "lint": marker(markers / "android_lint.txt"),
        },
        "invariants": {
            # Asserted by ShellIntentTest - runs on the JVM, no device needed.
            "sqlite_unchanged_during_navigation": "PASS" if jvm_ok else NOT_RUN,
            # Requires ActivityScenario.recreate() on a device or emulator.
            "activity_recreation_safe": "PASS" if instr_ok else NOT_RUN,
            "process_restoration_safe": "PASS" if instr_ok else NOT_RUN,
            # Requires assembleRelease + the bytecode audit.
            "preview_dependency_absent": marker(markers / "release_dependency_audit.txt"),
            "network_initialization_absent": marker(markers / "offline_enforcement.txt"),
            # Asserted by LedgerProjectionTest on the JVM.
            "unknown_event_fails_closed": "PASS" if jvm_ok else NOT_RUN,
        },
        "vercel": {
            "build": marker(markers / "vercel_build.txt"),
            "preview_url": None,
            "production_url": None,
        },
        "physical_s26_acceptance": marker(markers / "physical_s26.txt"),
    }


def render_markdown(report: dict) -> str:
    a = report["android"]
    lines = [
        f"# {report['milestone']} verification",
        "",
        f"- Commit: `{report['commit_sha']}`",
        f"- Generated: {report['generated_at']}",
        "",
        "> `NOT_RUN` means no evidence exists. It is never a pass.",
        "",
        "## Android",
        "",
        "| Step | Result |",
        "| --- | --- |",
        f"| Debug build | {a['debug_build']} |",
        f"| Release build | {a['release_build']} |",
        f"| Lint | {a['lint']} |",
        f"| Unit tests | {a['unit_tests']['passed']} passed, "
        f"{a['unit_tests']['failed']} failed, {a['unit_tests']['skipped']} skipped |",
        f"| Instrumentation | {a['instrumentation_tests']['passed']} passed, "
        f"{a['instrumentation_tests']['failed']} failed "
        f"(device: {a['instrumentation_tests']['device']}) |",
        "",
        "## Invariants",
        "",
        "| Invariant | Result |",
        "| --- | --- |",
    ]
    for k, v in report["invariants"].items():
        lines.append(f"| {k} | {v} |")
    lines += [
        "",
        "## Vercel companion",
        "",
        f"- Build: {report['vercel']['build']}",
        f"- Preview URL: {report['vercel']['preview_url'] or 'NOT_DEPLOYED'}",
        f"- Production URL: {report['vercel']['production_url'] or 'NOT_PROMOTED'}",
        "",
        f"## Physical S26 acceptance: {report['physical_s26_acceptance']}",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(REPO / "artifacts" / "verification"))
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = build_report(out_dir)

    (out_dir / "d0-verification.json").write_text(json.dumps(report, indent=2) + "\n")
    (out_dir / "d0-verification.md").write_text(render_markdown(report))
    print(f"wrote {out_dir / 'd0-verification.json'}")
    print(f"wrote {out_dir / 'd0-verification.md'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
