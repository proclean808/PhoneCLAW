#!/usr/bin/env python3
"""Run the whole Platformula suite and print a machine-readable summary.

    python3 platformula/tests/run_all.py [--json] [-v]

Exit code 0 only when every test passes.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG_ROOT = os.path.abspath(os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(PKG_ROOT, "src"))
sys.path.insert(0, PKG_ROOT)

SUITES = [
    ("static validation", "tests.test_static"),
    ("json-schema validation", "tests.test_schemas"),
    ("ingest fixture", "tests.test_ingest"),
    ("source harvester", "tests.test_harvest"),
    ("piecepipe round trip + corruption rejection", "tests.test_piecepipe"),
    ("threadlocker fixture", "tests.test_threadlocker"),
    ("hermes / obsidian discovery", "tests.test_discovery"),
    ("monorepo index + pla-status smoke", "tests.test_index_status"),
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json", action="store_true")
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args()

    loader = unittest.TestLoader()
    results = []
    overall_ok = True
    stream = sys.stderr if args.json else sys.stdout

    for label, module in SUITES:
        suite = loader.loadTestsFromName(module)
        started = time.time()
        runner = unittest.TextTestRunner(stream=stream, verbosity=2 if args.verbose else 1)
        outcome = runner.run(suite)
        ok = outcome.wasSuccessful()
        overall_ok = overall_ok and ok
        results.append(
            {
                "suite": label,
                "module": module,
                "tests": outcome.testsRun,
                "failures": len(outcome.failures),
                "errors": len(outcome.errors),
                "skipped": len(outcome.skipped),
                "status": "PASS" if ok else "FAIL",
                "seconds": round(time.time() - started, 3),
                "detail": [
                    {"test": str(t), "trace": tb.strip().splitlines()[-1]}
                    for t, tb in list(outcome.failures) + list(outcome.errors)
                ],
            }
        )

    summary = {
        "schema": "platformula.test-report/v1",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "python": sys.version.split()[0],
        "status": "PASS" if overall_ok else "FAIL",
        "total_tests": sum(r["tests"] for r in results),
        "total_failures": sum(r["failures"] + r["errors"] for r in results),
        "suites": results,
    }
    if args.json:
        print(json.dumps(summary, indent=2, sort_keys=True))
    else:
        print("\n" + "=" * 72)
        print("PLATFORMULA TEST REPORT   %s   python %s" % (summary["generated_at"], summary["python"]))
        print("=" * 72)
        for result in results:
            print("%-6s %-46s %3d test(s)  %5.2fs" % (result["status"], result["suite"], result["tests"], result["seconds"]))
            for detail in result["detail"]:
                print("       ! %s  %s" % (detail["test"], detail["trace"]))
        print("-" * 72)
        print("%s  %d test(s), %d failure(s)" % (summary["status"], summary["total_tests"], summary["total_failures"]))
    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
