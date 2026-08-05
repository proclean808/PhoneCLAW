# Vercel companion deployment

## What Vercel does and does not host

Vercel deploys **only** the companion web surface: architecture documentation,
D0 build status, verification results, sanitized schema inspection, and
installation instructions.

Vercel does **not** build, host or serve the APK, and never holds control-plane
authority.

Prohibited on Vercel: authoritative ledger, remote job controls, capability
approval, Android command execution, Termux bridge, device secrets, provider
credentials, raw private audit payloads, fabricated node status, simulated
online devices.

Where real telemetry is unavailable the UI renders `NOT_CONNECTED`,
`NOT_VERIFIED` or `NO_RUNTIME_TELEMETRY`. It never invents healthy status.

## Project configuration

| Setting | Value |
| --- | --- |
| Root Directory | `apps/phoneclaw-console` |
| Framework | Next.js |
| Install Command | repository package-manager default |
| Build Command | application `package.json` build script |
| Output | framework default |

Use a separate Vercel project for `apps/phoneclaw-docs` if independent
documentation deployment is wanted. Several projects may reference directories
in the same monorepo.

## Commands

```sh
pnpm install --frozen-lockfile
pnpm --filter phoneclaw-console lint
pnpm --filter phoneclaw-console build

vercel deploy --cwd apps/phoneclaw-console
```

Controlled production path:

```sh
vercel pull --yes --environment=production --cwd apps/phoneclaw-console --token="$VERCEL_TOKEN"
vercel build --prod --cwd apps/phoneclaw-console --token="$VERCEL_TOKEN"
vercel deploy --prebuilt --prod --cwd apps/phoneclaw-console --token="$VERCEL_TOKEN"
```

Preferred flow: feature branch → preview deployment → tests → human inspection
→ promote the verified deployment without rebuilding.

`VERCEL_TOKEN` belongs in CI secrets. Never commit it, and never place secrets
in `vercel.json`.
