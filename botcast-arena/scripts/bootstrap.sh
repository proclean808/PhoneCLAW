#!/usr/bin/env bash
#
# Create the "BotCast Arena - AI Team Sports" repo from this directory and
# deploy it to Vercel.
#
# This session could not do either step itself: its GitHub token is scoped to a
# single existing repository, and api.vercel.com is blocked by the sandbox
# network policy. Run this anywhere you are logged into gh + vercel.
#
#   ./scripts/bootstrap.sh [repo-name]
#
# Requires: gh (authenticated), vercel (authenticated), git.

set -euo pipefail

REPO_NAME="${1:-botcast-arena-ai-team-sports}"
DESCRIPTION="BotCast Arena - AI Team Sports. Platformula.ONE control plane and arena experience."
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for tool in git gh vercel; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "error: '$tool' is not installed or not on PATH" >&2
    exit 1
  }
done

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "==> Staging application from $SRC_DIR"
# Copy the app so it sits at the repo root — .github/workflows must be top
# level for Actions to pick it up.
tar -C "$SRC_DIR" \
  --exclude=node_modules \
  --exclude=.next \
  --exclude=.vercel \
  -cf - . | tar -C "$STAGE" -xf -

cd "$STAGE"
git init -q -b main
git add -A
git commit -q -m "BotCast Arena — AI Team Sports: initial build

Canonical contracts (M01), Arena control plane (M02), shared room UI (M03),
fail-closed model gateway (M04), persona/seat registry (M05) and append-only
evidence ledger (M06), with acceptance tests for the gates each claims."

echo "==> Creating GitHub repository: $REPO_NAME"
gh repo create "$REPO_NAME" --private --description "$DESCRIPTION" --source=. --remote=origin --push

echo "==> Linking and deploying to Vercel"
# Non-fatal: if the project does not exist yet, `vercel deploy --yes` creates it.
vercel link --yes --project "$REPO_NAME" || true
vercel deploy --prod --yes

cat <<'DONE'

==> Done.

The deployment starts DEGRADED_NO_PROVIDERS on purpose: no model credentials
are set, so every model seat is BLOCKED and the gateway refuses to substitute a
provider. Floor control, the phase machine, sealed answers and the ledger all
work without them.

To bring seats online, add credentials in the Vercel project settings, e.g.
  ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY

Then redeploy and check /api/health — status flips to OPERATIONAL once at
least one provider is configured.

Before /status can report anything better than "master review does not pass",
episode state needs a Postgres-backed store. Serverless memory is not durable.
DONE
