# PlatFormula.One — Landing Page Outline

---

## Section 1: Hero

**Purpose:** State the core value proposition in one headline. Establish the category immediately.

**Headline (H1):**
Your AI Agent Runs the Phone. Locally. Privately. Yours.

**Subheadline:**
PlatFormula.One gives AI agents authorized, auditable control over an Android device — no cloud, no data leaving the device, no third-party dependency.

**Primary CTA:**
Get Started (self-hosted) — links to GitHub / quickstart docs

**Secondary CTA:**
View the Architecture — scrolls to How It Works section

**Visual:**
A terminal + phone screen split: on the left, an MCP tool call in JSON; on the right, the resulting touch interaction on the phone display. Communicates "developer-native" and "real control" without a product demo video.

**Supporting trust signal (single line below CTAs):**
Open MCP standard. MIT licensed core. Works offline.

---

## Section 2: Problem Statement

**Section label:** The Gap

**Headline:** Cloud AI agents that control phones trade your data for convenience.

**Body (three-column problem grid):**

| Problem | Status Quo | Cost |
|---|---|---|
| Data privacy | Screen content, inputs, and queries leave the device | Compliance exposure, personal data leakage |
| Vendor lock-in | Tied to OpenAI, Anthropic, or Google inference endpoints | API costs scale with usage, no offline fallback |
| No persistent memory | Each agent session is stateless | Agents forget context, re-derive decisions expensively |
| Fragile control surfaces | ADB hacks without policy enforcement | Security holes, no audit trail |

**Transition line:**
PlatFormula.One closes the gap: on-device inference, fail-closed access control, and persistent memory through a standard protocol every major AI client already speaks.

---

## Section 3: Solution / How It Works

**Section label:** How It Works

**Headline:** One MCP server. Full phone control. Zero cloud.

**Step 1 — Connect**
plugin-base exposes an MCP server on port 8787. Point any MCP-compatible AI client (Claude, Cursor, custom agent) at it. Shizuku or ADB handles the Android permission layer — no root required.

**Step 2 — Control**
Your agent calls standard MCP tools: `screen_capture`, `tap`, `swipe`, `type_text`, `run_adb_command`. PhoneCLAW enforces capability policies and logs every action to an audit trail before execution.

**Step 3 — Remember**
Hermes AI Gateway routes tasks between interchangeable models (Ollama, llama.cpp). Every session writes to an Obsidian vault — persistent, searchable, yours. The agent picks up exactly where it left off.

**Architecture diagram placeholder:**
Simplified version of the README ASCII diagram — AI Agent → plugin-base → PhoneCLAW → Android Device, with Obsidian vault as a persistent side channel.

---

## Section 4: Key Features

**Section label:** What You Get

**Headline:** Built for developers who need real control.

| Feature | One-line benefit | Technical proof point |
|---|---|---|
| On-device inference | No API keys, no usage bills, no data egress | Ollama + llama.cpp via model-bridge; swap models without config changes |
| Open MCP standard | Works with any MCP-compatible client today | Built on `@modelcontextprotocol/sdk` 1.32; HTTP and stdio transports |
| Fail-closed security | Unauthorized actions are blocked, not just logged | PhoneCLAW policy engine; `resolve()` throws on device ambiguity |
| Persistent agent memory | Agents remember across sessions and reboots | Obsidian vault via Syncthing; structured receipts in AI_Brain |
| Audit trail by default | Every tool call is logged before execution | PhoneCLAW + MongoDB; evidence written to vault |
| Modular architecture | Add capabilities without touching the core | One `registerXxx(server)` export per module; vision-plugin ships as a standalone |

---

## Section 5: Social Proof / Traction Hooks

**Section label:** Built in the Open

**Credibility signals (priority order as they become available):**

1. GitHub star count — embed live badge once repo is public
2. Community quote block — one real quote from an early tester or collaborator
3. Compatible-with logos — Claude, Cursor, Ollama, llama.cpp (ecosystem signals, not endorsements)
4. "As seen in" bar — Hacker News, developer blog, podcast mention
5. Traction number — "X developers running PlatFormula.One in production"

**Interim copy (for launch without traction):**

> "Join the early access list — be among the first developers to run a fully local, fully auditable AI phone agent."

Email capture form. Single field. No spam promise inline.

---

## Section 6: Pricing CTA

**Section label:** Plans

**Headline:** Start free. Scale when you're ready.

Tier summary cards (detailed structure in pricing-model.md). Each card: tier name, price, one-sentence positioning, three-bullet feature summary, CTA button.

**CTA buttons:**
- Hobbyist: "Clone the Repo"
- Indie: "Get Indie Access"
- Pro: "Talk to Jonathan"

**Subtext below cards:**
The core is MIT licensed and always will be. Paid tiers fund managed infrastructure and priority support — not access to the protocol.

---

## Section 7: Footer

| Column 1 | Column 2 | Column 3 | Column 4 |
|---|---|---|---|
| PlatFormula.One wordmark | Docs | GitHub | Jonathan Behrendt |
| Short tagline | Quickstart | Issues / Discussions | Contact |
| Copyright 2026 | Architecture | Changelog | Privacy Policy |
| — | PhoneCLAW | License (MIT) | Terms |

**Tagline (footer):**
Local-first AI agent infrastructure for Android.
