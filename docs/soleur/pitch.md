# PlatFormula.One

**Investor & Partner Pitch — October 2026**
**Owner: Jonathan Behrendt**

---

## Problem / Opportunity

Every major AI agent platform today routes intelligence through the cloud. That means latency, subscription lock-in, data exposure, and a hard dependency on third-party uptime. For users who handle sensitive workflows — personal finance, health, legal, enterprise ops — sending screen contents and touch events to a remote server is a non-starter.

Meanwhile, flagship Android hardware (Samsung Galaxy S26 and equivalents) now ships with NPU-class silicon capable of running 7B–13B parameter models locally. The infrastructure gap is not compute — it is the agent control layer. No credible open platform exists today that gives an AI agent authorized, policy-gated, fail-closed control over a physical Android device without any cloud dependency.

That gap is the opportunity.

---

## Solution

PlatFormula.One is a local-first AI agent operating stack for Android. It exposes a Node.js MCP (Model Context Protocol) hub on port 8787 that gives AI agents programmatic, policy-governed control over a real device: screen capture, touch input, local inference, and service health — all running on-device.

**Key differentiators:**

| Capability | PlatFormula.One | Cloud-agent alternatives |
|---|---|---|
| Cloud dependency | None — fully air-gappable | Required |
| Device authorization | Shizuku / ADB, fail-closed verification | API key only |
| Inference | ollama (11434) + llama.cpp (8081) on-device | Remote LLM APIs |
| Agent memory | Persistent Obsidian vault + Hermes collaboration | Session-only or SaaS |
| Policy enforcement | PhoneCLAW capability registry, per-tool gating | None or platform-level |
| Model flexibility | Interchangeable — swap without re-architecting | Vendor-locked |

The stack is modular: plugin-base (MCP server), ghost-android-agent (Python FastAPI v1.5.1), hermes-gateway, ai-brain-vault, recovery-watchdog, vision-plugin, and gstack telemetry via Supabase.

---

## Target Customer / Use Case

**Primary:** Privacy-conscious power users and prosumer developers who want a capable personal AI that never leaves their device — automation of daily workflows (scheduling, research, form-fill, app control) without surrendering data.

**Secondary:** Enterprise and regulated-industry buyers (healthcare, legal, defense contractors) that cannot use cloud-routed AI agents due to compliance constraints. A single enrolled device becomes a compliant AI workstation.

**Near-term use cases:** autonomous screen-task automation, local voice-to-action pipelines, offline AI assistant for travel or secure facilities, developer SDK for building privacy-first Android agent apps.

---

## Business Model Hypothesis

| Tier | Mechanism | Target |
|---|---|---|
| Open core | Free MCP hub + base plugins on GitHub | Developer adoption, community |
| Pro license | PhoneCLAW advanced policies, vision-plugin, telemetry dashboard | $9–29/month, prosumer |
| Enterprise | Managed deployment kit, audit logs, multi-device fleet support | $500–2,000/month per org |
| SDK / OEM | License the control layer to device makers or AI hardware startups | Revenue share / flat fee |

Monetization follows the HashiCorp / Kong model: open core drives distribution; enterprise hardening and support drives revenue.

---

## Traction / Technical Proof Points

- Working MCP server hub with screen capture, touch input, inference routing, and health endpoints — running on physical Samsung Galaxy S26 hardware today.
- ghost-android-agent at v1.5.1 — versioned, in active development.
- Local inference confirmed via ollama and llama.cpp with no external API calls required.
- Persistent multi-agent collaboration implemented (Hermes gateway + Obsidian vault).
- Recovery watchdog operational — the stack self-heals without human intervention.
- Policy-gated capability registry (PhoneCLAW) enforcing fail-closed device verification.
- Supabase telemetry via gstack — observability infrastructure already in place.

This is not a prototype deck. The core control loop works on real hardware.

---

## Ask / Next Step

**Seeking:** a seed conversation with one or two aligned partners — whether a pre-seed investor, an AI hardware OEM, or a privacy-focused enterprise buyer willing to co-develop the first production deployment.

**Immediate ask:** 30-minute technical demo on live hardware. No slides required — the device runs the pitch.

**Contact:** Jonathan Behrendt — proclean808@gmail.com

---

*PlatFormula.One — local intelligence, real control.*
