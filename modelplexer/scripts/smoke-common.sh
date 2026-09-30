#!/usr/bin/env bash
# Shared Platformula/Modelplexer smoke test. Sourced by smoke-linux.sh and smoke-termux.sh.
#
# Inputs (env):
#   BUILD_TAGS   go build tags (e.g. noduckdb)
#   PFMPLEXSRV   prebuilt pfmplexsrv binary (skip build)
#   PFSTUB       prebuilt pfstub binary (skip build)
#   RUNNER       optional wrapper for binaries (e.g. qemu-aarch64-static)
#   LLMUX_URL    llmux base URL; when unset an llmux stand-in is started
#   LLMUX_MODEL  model name for llmux (required when LLMUX_URL is set)
#   MCP_COMMAND  MCP stdio server command; when unset the fixture MCP server is used
#   MCP_ARGS     arguments for MCP_COMMAND
#   A2A_URL      A2A agent base URL; when unset an A2A stand-in is started
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pfsmoke.XXXXXX")"
PIDS=()
PASS=0
FAIL=0

cleanup() {
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  wait 2>/dev/null
}
trap cleanup EXIT

ok()   { PASS=$((PASS+1)); echo "PASS  $*"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL  $*"; }
info() { echo "----  $*"; }

check() { # check <name> <haystack> <needle>...
  local name="$1" hay="$2"; shift 2
  for n in "$@"; do
    if ! grep -qF -- "$n" <<<"$hay"; then bad "$name (missing: $n)"; echo "      got: ${hay:0:600}"; return; fi
  done
  ok "$name"
}

wait_port() { # wait_port <host:port>
  for _ in $(seq 1 50); do
    curl -s -o /dev/null "http://$1/" && return 0
    sleep 0.2
  done
  return 1
}

run_smoke() {
  info "uname: $(uname -a)"
  info "go: $(command -v go >/dev/null && go version || echo 'n/a (prebuilt binaries)')"
  info "work dir: $WORK"

  if curl -s -o /dev/null http://127.0.0.1:4141/; then
    bad "port 4141 already in use (mplexsrv listens on :4141)"; return 1
  fi

  if [ -z "${PFMPLEXSRV:-}" ]; then
    info "building pfmplexsrv, mplexsrv, pfstub (tags: ${BUILD_TAGS:-none})"
    (cd "$ROOT" && go build -tags "${BUILD_TAGS:-}" -o "$WORK/pfmplexsrv" ./cmd/pfmplexsrv \
      && go build -tags "${BUILD_TAGS:-}" -o "$WORK/mplexsrv" ./cmd/mplexsrv \
      && go build -o "$WORK/pfstub" ./internal/fixtures/pfstub) || { bad "build"; return 1; }
    ok "build"
    PFMPLEXSRV="$WORK/pfmplexsrv"; PFSTUB="$WORK/pfstub"
  fi
  info "pfmplexsrv: $(file -b "$PFMPLEXSRV" 2>/dev/null | cut -c1-90)"

  local R="${RUNNER:-}"

  if [ -z "${LLMUX_URL:-}" ]; then
    $R "$PFSTUB" llmux 127.0.0.1:13000 & PIDS+=($!)
    LLMUX_URL="http://127.0.0.1:13000"; LLMUX_MODEL="stub-model"; LLMUX_KIND="stand-in"
    wait_port 127.0.0.1:13000 || { bad "llmux stand-in did not start"; return 1; }
  else
    LLMUX_KIND="real"
    [ -n "${LLMUX_MODEL:-}" ] || { bad "LLMUX_MODEL must be set with LLMUX_URL"; return 1; }
  fi
  info "llmux ($LLMUX_KIND): $LLMUX_URL model=$LLMUX_MODEL"

  if [ -z "${A2A_URL:-}" ]; then
    $R "$PFSTUB" a2a 127.0.0.1:13001 & PIDS+=($!)
    A2A_URL="http://127.0.0.1:13001"
    wait_port 127.0.0.1:13001 || { bad "a2a stand-in did not start"; return 1; }
  fi

  local mcp_cmd mcp_args
  if [ -n "${MCP_COMMAND:-}" ]; then
    mcp_cmd="$MCP_COMMAND"; mcp_args="${MCP_ARGS:-}"
  elif [ -n "$R" ]; then
    mcp_cmd="$(command -v "$R")"; mcp_args="$PFSTUB mcp"
  else
    mcp_cmd="$PFSTUB"; mcp_args="mcp"
  fi

  cat > "$WORK/smoke.yaml" <<YAML
routes:
  - path: /chat
    workflow: {ref: chat}
  - path: /act
    workflow: {ref: act}
workflows:
  - name: chat
    stages:
      - name: answer
        steps:
          - {type: service, ref: llmux/local, action: completion, params: {prompt: \$_input}, var: _response}
  - name: act
    stages:
      - name: plan
        steps:
          - {type: tool, ref: device-tools, action: list, var: tools}
          - {type: agent, ref: peer-agent, action: discover, var: agent}
          - {type: service, ref: stub/planner, action: completion, params: {prompt: "PROPOSE \$_input"}, var: plan}
          - {type: proposal, action: create, params: {request: \$plan, proposer: stub/planner}, var: _response}
services:
  - name: llmux/local
    type: llmux
    config: {url: "$LLMUX_URL", model: "$LLMUX_MODEL", contextWindow: "8192"}
  - name: stub/planner
    type: llmux
    config: {url: "http://127.0.0.1:13002", model: planner, locality: local}
tools:
  - name: device-tools
    type: mcp
    config: {command: "$mcp_cmd", args: "$mcp_args", timeout: 60s}
agents:
  - name: peer-agent
    type: a2a
    config: {url: "$A2A_URL"}
platformula:
  probeTimeout: 20s
  node:
    id: smoke-node
    role: smoke
    device: {capabilities: [smoke-test]}
YAML

  # the planner is always a stand-in so the proposal path is deterministic
  $R "$PFSTUB" llmux 127.0.0.1:13002 & PIDS+=($!)
  wait_port 127.0.0.1:13002 || { bad "planner stand-in did not start"; return 1; }

  (cd "$WORK" && exec $R "$PFMPLEXSRV" "$WORK/smoke.yaml") >"$WORK/pfmplexsrv.log" 2>&1 & PIDS+=($!)
  wait_port 127.0.0.1:4141 || { bad "pfmplexsrv did not start"; cat "$WORK/pfmplexsrv.log"; return 1; }
  ok "pfmplexsrv boot"

  local out
  out="$(curl -s http://127.0.0.1:4141/platformula/capabilities)"
  check "capabilities: node metadata" "$out" '"id":"smoke-node"' '"os":' '"arch":' '"cpus":' '"declared":["smoke-test"]'
  check "capabilities: llmux model available" "$out" '"ref":"llmux/local","provider":"llmux","target":"'"$LLMUX_MODEL"'"' '"contextWindow":8192'
  check "capabilities: mcp tool discovered" "$out" '"kind":"tool","ref":"device-tools","provider":"mcp"'
  check "capabilities: a2a agent discovered" "$out" '"kind":"agent","ref":"peer-agent","provider":"a2a"'
  if grep -q '"ref":"llmux/local"[^}]*"available":true' <<<"$out"; then ok "capabilities: llmux reachable"; else bad "capabilities: llmux reachable"; fi
  echo "$out" > "$WORK/capabilities.json"

  out="$(curl -s -m 600 -X POST --data 'Reply with the single word: pong' http://127.0.0.1:4141/chat)"
  if [ "$LLMUX_KIND" = "stand-in" ]; then
    check "chat via llmux adapter" "$out" 'echo[stub-model]: Reply with the single word: pong'
  else
    check "chat via llmux adapter (real llmux)" "$out" '"Completion":"'
  fi

  out="$(curl -s -X POST --data 'say hello' http://127.0.0.1:4141/act)"
  check "act workflow -> execution proposal" "$out" '"schema":"platformula.execution-proposal/v1"' '"authorization":{"required":true,"authority":"logic-lattice","status":"pending"}' '"actionDigest":"sha256:'
  check "model-supplied authorization ignored" "$out" 'ignored request field \"authorized\"'

  if [ -z "${MCP_COMMAND:-}" ]; then
    out="$(curl -s -w ' http=%{http_code}' -X POST --data '{"kind":"tool","ref":"device-tools","target":"echo","arguments":{"text":"hi"}}' http://127.0.0.1:4141/platformula/proposals)"
    check "POST /platformula/proposals (tool)" "$out" 'http=201' '"target":"echo"'
  fi

  out="$(curl -s -w ' http=%{http_code}' -X POST --data '{"kind":"agent","ref":"peer-agent","message":"summarize"}' http://127.0.0.1:4141/platformula/proposals)"
  check "POST /platformula/proposals (agent)" "$out" 'http=201' '"provider":"a2a"'

  out="$(curl -s -w ' http=%{http_code}' -X POST --data '{"kind":"shell","ref":"x","authorized":true}' http://127.0.0.1:4141/platformula/proposals)"
  check "invalid request rejected" "$out" 'http=422'

  out="$(curl -s -o /dev/null -w 'http=%{http_code}' -X POST http://127.0.0.1:4141/platformula/commit)"
  check "no execution endpoint exposed" "$out" 'http=404'

  if [ -x "$WORK/mplexsrv" ] && [ -f "$ROOT/mplex.yaml" ]; then
    kill "${PIDS[-1]}" 2>/dev/null; wait "${PIDS[-1]}" 2>/dev/null
    (cd "$WORK" && exec timeout 5 "$WORK/mplexsrv" "$ROOT/mplex.yaml") >"$WORK/mplexsrv-upstream.log" 2>&1
    out="$(cat "$WORK/mplexsrv-upstream.log")"
    check "upstream mplexsrv boots supplied mplex.yaml" "$out" 'starting server'
  fi

  echo
  echo "smoke: $PASS passed, $FAIL failed (logs: $WORK)"
  [ "$FAIL" -eq 0 ]
}
