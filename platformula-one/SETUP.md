# PlatFormula.One — QM deployment

This directory is the QM deployment for the **PlatFormula.One** organization. It
was scaffolded with `qm init --org platformula-one --target fly` against
`@yc-software/qm@0.1.4`.

`AGENTS.md` explains what each file in this directory is for, and `deployment.md`
is the full deployment walkthrough. This file records only what is specific to
this organization: the decisions already made, and the steps that still need a
human with credentials.

## What is already decided

| Setting | Value | Why |
| --- | --- | --- |
| `orgId` | `platformula-one` | Org ids must be a lowercase DNS label, so `PlatFormula.One` normalizes to this. Fly app names and container names derive from it. |
| `target` | `fly` | Deploys the control plane as Fly apps. `aws` is the other production target; `docker` is local-only. |
| `modelProvider` | `anthropic` | Makes `ANTHROPIC_API_KEY` a required secret and points the base model at Anthropic. No specific model is pinned, so the provider default is used. |
| `services` | `core`, `slack`, `web-ui`, `admin`, `portal`, `auth` | The full first-party set: agent runtime, Slack surface, browser chat, operator dashboard, public sign-in front door, and the built-in email sign-in broker. |
| `publicUrl` | `https://platformula-one-portal.fly.dev` | The default Fly hostname. Change this first if PlatFormula.One is bringing its own domain — every service URL derives from it. |
| `region` / `flyOrg` | `sjc` / `personal` | Scaffold defaults. Set `flyOrg` to the real Fly organization before deploying, or the apps land in someone's personal org. |
| Email transport | `resend` | Sign-in links are delivered through Resend. Switch `env.auth.AUTH_EMAIL_TRANSPORT` to `smtp` to use a relay instead. |
| Security posture | Auto (QM default) | Not set in config. External data and tool results are screened by a classifier before reaching the model. Tighten to Strict from the Admin page if needed. |

The sandbox layer still ships the scaffold's example `greet` skill and
`example-tool`. They are a working template to copy — replace or delete them once
PlatFormula.One's real skills and tools are known.

## Before deploying: three decisions

1. **Domain.** Keep `platformula-one-portal.fly.dev` or point `publicUrl` at a
   custom domain. Everything else derives from it, so change it before running
   `qm setup` — afterwards you must re-render the Slack manifests.
2. **Fly organization.** `flyOrg` is `personal`. Set it to PlatFormula.One's Fly
   org so the apps are owned by the company, not an individual.
3. **Who can sign in.** The scaffold requires `AUTH_ALLOWED_EMAILS`, an explicit
   comma-separated allowlist. To admit a whole domain instead, add
   `"AUTH_ALLOWED_EMAIL_DOMAIN": "platformula.one"` to `env.auth` in
   `qm.config.jsonc` and `AUTH_ALLOWED_EMAILS` stops being required.

## Secrets

`.env` exists here, holds mode-`0600` values, and is gitignored — never commit it
or paste values into any other file. `.env.example` is the catalog: it documents
every secret and is safe to commit.

Eight secrets were generated locally and are already in `.env`:
`AUTH_CLIENT_SECRET`, `AUTH_TOKEN_SECRET`, `CAPABILITY_SECRET`,
`CONNECTOR_SECRET_KEY`, `CORE_SIGNING_SECRET`, `PORTAL_IDENTITY_SECRET`,
`PORTAL_SESSION_SECRET`, `SKILL_SIGNING_SECRET`. `AUTH_SIGNING_JWK` (a P-256
private JWK) was generated too, and `PUBLIC_API_URL` was set to `publicUrl`.

Six still need a human, because each one is an account credential or a policy
decision:

| Secret | Where it comes from |
| --- | --- |
| `ANTHROPIC_API_KEY` | The Anthropic console. Bills every agent turn. |
| `RESEND_API_KEY` | The Resend dashboard. Delivers sign-in links. |
| `AUTH_EMAIL_FROM` | A sender Resend has verified, e.g. `PlatFormula.One <no-reply@platformula.one>`. |
| `AUTH_ALLOWED_EMAILS` | The people allowed to sign in, comma-separated. Not needed if you set `AUTH_ALLOWED_EMAIL_DOMAIN` instead. |
| `ADMIN_GRANTS` | The initial administrator seed — the first account that can reach the Admin page. |
| `FLY_SANDBOX_API_TOKEN` | `fly apps create platformula-one-sandboxes` then `fly tokens create deploy -a platformula-one-sandboxes -x 8760h`. |

`npm exec qm -- setup` walks these interactively with per-provider instructions,
which is easier than editing `.env` by hand.

## Remaining steps

Run everything from this directory. **Node 24 or newer is required** — the CLI
refuses to start on older runtimes.

```sh
npm install                      # already done; re-run on a fresh checkout
npm exec qm -- setup             # fill the six secrets above
npm exec qm -- check             # validate config, sandbox layer, and credentials
npm exec qm -- sandbox publish   # build and pin the sandbox image (required before `up`)
npm exec qm -- plan              # report what deploying would do, change nothing
npm exec qm -- up                # bring the deployment up and print the URLs
npm exec qm -- secrets push      # upload .env values to Fly
```

`qm check` passes today: the config, sandbox layer, and plugins are all valid. It
warns that no sandbox layer image is pinned yet, which is what
`qm sandbox publish` fixes — do that before `qm up`.

Slack is optional and can wait until after the first deploy. When you want it,
`slack-app-manifest.yml` creates the bot app; re-render it with
`npm exec qm -- slack render` if `publicUrl` changes, then
`npm exec qm -- outputs` prints the creation links.

After the stack is up, `npm exec qm -- status`, `npm exec qm -- logs [service]`,
and `npm exec qm -- down` show what is running, tail logs, and stop it.
