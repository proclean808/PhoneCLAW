# PlatFormula.One — Pricing Model

---

## Positioning

**Value metric:** Per managed device. The output of the product is a controlled, auditable Android device; each additional device is a discrete unit of value delivered.

**Open-source anchor:** The MIT-licensed core (plugin-base, PhoneCLAW backend, ghost-android-agent) remains genuinely free. Paid tiers layer on: managed cloud relay for remote access, pre-built capability packs, hosted PhoneCLAW dashboard, support SLA, and multi-device orchestration.

---

## Tier 1 — Hobbyist (Free, Self-Hosted)

**Price:** $0, forever

**Positioning:** For developers exploring local AI phone control on their own hardware.

**Value metric:** One device, one user, local network only

**Included:**
- Full plugin-base MCP server (screen capture, touch, ADB bridge, model bridge)
- PhoneCLAW capability registry and policy engine (self-hosted)
- ghost-android-agent (Python FastAPI, self-hosted)
- Hermes gateway (self-hosted)
- Obsidian vault persistence (local Syncthing)
- vision-plugin (stdio MCP adapter)
- Community support (GitHub Discussions)
- MIT license — deploy, modify, fork

**Not included:**
- Managed cloud relay (remote access outside local network)
- Hosted PhoneCLAW dashboard
- Pre-built capability packs
- Priority support
- Multi-device orchestration

**CTA:** Clone the Repo

---

## Tier 2 — Indie ($19 / month per device)

**Price:** $19/month per managed device (annual: $180/year per device)

**Positioning:** For independent developers and small teams running PlatFormula.One in personal or small-scale production.

**Included (everything in Hobbyist, plus):**
- Managed cloud relay — secure tunnel for remote MCP access outside local network
- Hosted PhoneCLAW dashboard — web UI for capability registry, policy management, audit log review
- Two pre-built capability packs (e.g., browser automation, notification monitor)
- Email support (48-hour response SLA)
- Early access to new capability packs

**Usage limit:** Up to 3 managed devices per account

**CTA:** Get Indie Access

---

## Tier 3 — Pro ($79 / month per device, min 3 devices)

**Price:** $79/month per managed device, minimum 3-device commitment ($237/month minimum; annual: $720/year per device)

**Positioning:** For developers, researchers, and small businesses running multi-device agent fleets or building products on top of PlatFormula.One.

**Included (everything in Indie, plus):**
- Unlimited managed devices (volume discount above 10 devices — contact for pricing)
- Multi-device orchestration layer — coordinate agent tasks across a fleet from a single control plane
- Full capability pack library (all current and future packs)
- Hosted Hermes gateway with persistent session state
- Priority support (4-hour response SLA, direct line to Jonathan)
- Custom capability pack development (one pack per quarter included)
- Access to private beta features
- Architecture review call (1 hour onboarding, 1 hour per quarter)

**CTA:** Talk to Jonathan

---

## Summary Table

| Feature | Hobbyist | Indie | Pro |
|---|---|---|---|
| Price | Free | $19/device/mo | $79/device/mo |
| Annual option | — | $180/device/yr | $720/device/yr |
| Managed devices | 1 (local only) | Up to 3 | Unlimited |
| plugin-base (MCP server) | Yes | Yes | Yes |
| PhoneCLAW (self-hosted) | Yes | Yes | Yes |
| ghost-android-agent | Yes | Yes | Yes |
| Obsidian vault persistence | Yes | Yes | Yes |
| Managed cloud relay | No | Yes | Yes |
| Hosted PhoneCLAW dashboard | No | Yes | Yes |
| Capability packs | No | 2 included | Full library |
| Multi-device orchestration | No | No | Yes |
| Hosted Hermes gateway | No | No | Yes |
| Custom capability pack | No | No | 1/quarter |
| Support | Community | Email 48h SLA | Direct 4h SLA |
| Architecture review | No | No | 1h onboarding + 1h/quarter |

---

## Notes

- Do not put the MCP protocol, Shizuku integration, or PhoneCLAW policy engine behind a paywall — these are the trust-building primitives.
- Future Team tier at $49/device/month (5-device minimum, self-service onboarding) at sufficient scale.
- Stripe integration path: managed relay + hosted dashboard are the only features requiring server-side infrastructure. Launch Indie with Stripe subscription + Cloudflare Tunnel relay before building the orchestration layer.
- No brand guide exists yet (`knowledge-base/marketing/brand-guide.md`). Run `soleur:marketing:brand-architect` before landing page copywriting or design.
