#!/usr/bin/env bash
# Boot the PlatFormula.ONE stack locally: control plane + Termux gateway.
#
# This is the same pair of processes that run on the S26 — the only difference
# on-device is that the app points straight at 127.0.0.1 instead of going
# through the preview proxy.
#
#   ./scripts/dev-up.sh          start both, write logs to .run/
#   ./scripts/dev-up.sh --stop   stop whatever this script started
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="$ROOT/.run"
PY="${PF1_PYTHON:-$ROOT/.venv/bin/python}"
BACKEND_PORT="${PF1_BACKEND_PORT:-8001}"
GATEWAY_PORT="${PF1_GATEWAY_PORT:-8788}"

mkdir -p "$RUN_DIR"

stop_all() {
  for name in backend gateway; do
    pidfile="$RUN_DIR/$name.pid"
    [[ -f "$pidfile" ]] || continue
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      # Wait for it to actually go, so a restart is not racing the old
      # process for the port it has not released yet.
      for _ in $(seq 1 40); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
      echo "stopped $name (pid $pid)"
    fi
    rm -f "$pidfile"
  done
}

if [[ "${1:-}" == "--stop" ]]; then
  stop_all
  exit 0
fi

if [[ ! -x "$PY" ]]; then
  echo "error: no python at $PY" >&2
  echo "create it with: python3 -m venv .venv && .venv/bin/pip install -r backend/requirements-minimal.txt" >&2
  exit 1
fi

# A token must exist before the gateway starts, and the same value has to be
# pasted into the app's Settings — the gateway rejects anything else.
if [[ -z "${PF1_GATEWAY_TOKEN:-}" ]]; then
  if [[ -f "$RUN_DIR/gateway.token" ]]; then
    PF1_GATEWAY_TOKEN="$(cat "$RUN_DIR/gateway.token")"
  else
    PF1_GATEWAY_TOKEN="$("$PY" -c 'import uuid; print(uuid.uuid4().hex)')"
    printf '%s' "$PF1_GATEWAY_TOKEN" > "$RUN_DIR/gateway.token"
    chmod 600 "$RUN_DIR/gateway.token"
  fi
fi
export PF1_GATEWAY_TOKEN

stop_all

# Refuse to start on top of something else. Without this the health probes
# below can be answered by a stranger already holding the port while our own
# process dies of a bind conflict — which looks exactly like success, and
# hands out a gateway token that authenticates against nothing.
port_busy() {
  "$PY" - "$1" <<'PYEOF'
import socket, sys
s = socket.socket()
try:
    s.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(0)   # busy
finally:
    s.close()
sys.exit(1)       # free
PYEOF
}

for spec in "control plane:$BACKEND_PORT" "gateway:$GATEWAY_PORT"; do
  label="${spec%%:*}"; port="${spec##*:}"
  # Give the kernel a moment: on a restart the listener we just stopped can
  # linger for a beat, and that is not a reason to refuse.
  for _ in $(seq 1 30); do
    port_busy "$port" || break
    sleep 0.1
  done
  if port_busy "$port"; then
    echo "error: port $port is already in use — cannot start the $label." >&2
    echo "stop whatever holds it (try ./scripts/dev-up.sh --stop) and retry." >&2
    exit 1
  fi
done

echo "starting control plane on 127.0.0.1:$BACKEND_PORT (storage: sqlite)"
(
  cd "$ROOT/backend"
  "$PY" -m uvicorn server:app --host 127.0.0.1 --port "$BACKEND_PORT" \
    > "$RUN_DIR/backend.log" 2>&1 &
  echo $! > "$RUN_DIR/backend.pid"
)

echo "starting Termux gateway on 127.0.0.1:$GATEWAY_PORT"
(
  cd "$ROOT/termux-gateway-reference"
  PF1_GATEWAY_PORT="$GATEWAY_PORT" "$PY" gateway.py \
    > "$RUN_DIR/gateway.log" 2>&1 &
  echo $! > "$RUN_DIR/gateway.pid"
)

alive() {
  local pidfile="$RUN_DIR/$1.pid"
  [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null
}

# Wait for both to answer rather than guessing with a fixed sleep. Checking the
# pids matters as much as checking the ports: if something else already holds
# a port, our process exits and the health probe would happily answer from the
# stranger — reporting success for a stack we did not start.
for i in $(seq 1 40); do
  for name in backend gateway; do
    if ! alive "$name"; then
      echo "error: $name exited during startup — last lines of $RUN_DIR/$name.log:" >&2
      tail -n 15 "$RUN_DIR/$name.log" >&2
      stop_all
      exit 1
    fi
  done
  if curl -fsS "http://127.0.0.1:$BACKEND_PORT/api/health" >/dev/null 2>&1 \
     && curl -fsS "http://127.0.0.1:$GATEWAY_PORT/health" >/dev/null 2>&1; then
    echo
    echo "both services are up."
    echo "  control plane : http://127.0.0.1:$BACKEND_PORT/api"
    echo "  gateway       : http://127.0.0.1:$GATEWAY_PORT"
    echo "  gateway token : $PF1_GATEWAY_TOKEN"
    if [[ -f "$ROOT/backend/data/control.token" ]]; then
      echo "  owner token   : $(cat "$ROOT/backend/data/control.token")"
    fi
    echo
    echo "Paste both into the app's Settings:"
    echo "  Control plane → owner token   (gates approvals and the audit trail)"
    echo "  Termux gateway → bearer token (authorises command execution)"
    echo "Logs: $RUN_DIR/backend.log, $RUN_DIR/gateway.log"
    exit 0
  fi
  sleep 0.25
done

echo "error: services did not come up in time — check $RUN_DIR/*.log" >&2
exit 1
