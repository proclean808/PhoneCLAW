#!/bin/bash
# Installs backend Python requirements for Claude Code cloud sessions.
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR"

# emergentintegrations is only published on Emergent's private index and is
# not imported anywhere, so it is skipped here.
reqs="$(mktemp)"
trap 'rm -f "$reqs"' EXIT
grep -v '^emergentintegrations' backend/requirements.txt > "$reqs"

python3 -m pip install --quiet --disable-pip-version-check --root-user-action=ignore \
  -r "$reqs" mongomock-motor httpx

# Lets tests import backend modules (e.g. `import reconciliation`) from the repo root.
echo "export PYTHONPATH=\"$CLAUDE_PROJECT_DIR/backend\${PYTHONPATH:+:\$PYTHONPATH}\"" >> "$CLAUDE_ENV_FILE"
