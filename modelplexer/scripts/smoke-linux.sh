#!/usr/bin/env bash
# Linux workstation smoke test: builds with the default (DuckDB/cgo) tags and runs
# pfmplexsrv against llmux/MCP/A2A stand-ins unless LLMUX_URL/MCP_COMMAND/A2A_URL are set.
source "$(dirname "$0")/smoke-common.sh"
BUILD_TAGS="${BUILD_TAGS:-}"
run_smoke
