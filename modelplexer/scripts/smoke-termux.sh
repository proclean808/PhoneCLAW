#!/usr/bin/env bash
# Android/Termux (aarch64) smoke test. Run on the device:
#   pkg install golang curl
#   LLMUX_MODEL=<model from your llmux config> ./scripts/smoke-termux.sh
# Uses the node's llmux at LLMUX_URL (default http://127.0.0.1:3000). Builds with
# -tags noduckdb because upstream's DuckDB driver ships only glibc static libraries.
source "$(dirname "$0")/smoke-common.sh"
BUILD_TAGS="${BUILD_TAGS:-noduckdb}"
if [ -z "${LLMUX_URL+x}" ] && [ -z "${PFMPLEXSRV:-}" ]; then
  LLMUX_URL="http://127.0.0.1:3000"
fi
if [ -n "${PREFIX:-}" ] && [[ "$PREFIX" != *com.termux* ]]; then
  echo "warning: not running under Termux (PREFIX=$PREFIX)"
fi
run_smoke
