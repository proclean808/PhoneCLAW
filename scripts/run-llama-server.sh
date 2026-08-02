#!/usr/bin/env bash
# Start the on-device reasoning server (the "AI" in the Termux-AI assistant).
#
# The assistant runs without this — the rule-based planner covers the seeded
# capabilities — but multi-step and free-form commands need a real model.
# Nothing here calls a cloud API: inference happens on the phone.
#
# On the S26, in Termux:
#   pkg install python clang cmake
#   pip install 'llama-cpp-python[server]'
#   # fetch a small instruct GGUF into models/ (a 1B-3B Q4_K_M is the right
#   # size class for a phone), then:
#   ./scripts/run-llama-server.sh models/<your-model>.gguf
#
# Then in the app: Settings → set the llama URL to http://127.0.0.1:8081 and
# flip REASONING to LOCAL AI on the Assistant screen.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL="${1:-${PF1_LLAMA_MODEL:-$ROOT/models/tinyllama.gguf}}"
PORT="${PF1_LLAMA_PORT:-8081}"
PY="${PF1_PYTHON:-$ROOT/.venv/bin/python}"
CTX="${PF1_LLAMA_CTX:-2048}"

if [[ ! -f "$MODEL" ]]; then
  cat >&2 <<EOF
error: no model file at $MODEL

The model weights are deliberately not in this repo (they are hundreds of MB
and are not ours to redistribute). Download an instruct-tuned GGUF and pass
its path:

    ./scripts/run-llama-server.sh /path/to/model.gguf

Note that models/*.gguf is gitignored, so keeping weights there is safe.
EOF
  exit 1
fi

if ! "$PY" -c 'import llama_cpp.server' >/dev/null 2>&1; then
  echo "error: llama-cpp-python[server] is not installed for $PY" >&2
  echo "install it with: $PY -m pip install 'llama-cpp-python[server]'" >&2
  exit 1
fi

echo "serving $(basename "$MODEL") on 127.0.0.1:$PORT (ctx=$CTX)"
echo "the app expects an OpenAI-compatible /v1/chat/completions here"
exec "$PY" -m llama_cpp.server \
  --model "$MODEL" \
  --host 127.0.0.1 \
  --port "$PORT" \
  --n_ctx "$CTX"
