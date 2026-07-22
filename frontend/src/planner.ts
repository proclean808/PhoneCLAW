// PlatFormula.ONE — planner orchestration.
//
// The full vertical slice runs here:
//   transcript -> plan (llama_local | rule_based) -> policy eval -> approvals?
//                -> real Termux gateway call -> verification -> audit record
//
// This module is deliberately explicit — no shortcuts. Every branch that
// cannot verify progress terminates with an honest verdict.

import { api, Capability, Plan, PolicyEvaluation, ExecutionEvidence, AuditRecord } from "@/src/api/client";
import { callGateway, ExecutionOutcome } from "@/src/api/termuxGateway";
import { planWithLlama, LlamaConfig } from "@/src/api/llamaClient";
import { config } from "@/src/state/config";

export interface RunResult {
  transcript: string;
  reasoning_source: "llama_local" | "rule_based";
  reasoning_reason?: string;                 // e.g. why we dropped to rule_based
  plan?: Plan;
  evaluation?: PolicyEvaluation;
  requiresApproval?: boolean;
  approvalIds?: string[];                    // created when approval is required
  execution?: ExecutionOutcome;
  audit?: AuditRecord;
  verdict: "success" | "partial" | "failed" | "denied" | "pending";
  message: string;                           // human-facing summary (also spoken)
}

function briefCaps(caps: Capability[]) {
  return caps.map((c) => ({
    id: c.id,
    label: c.label,
    description: c.description,
    args: c.args.map((a) => ({ name: a.name, type: a.type, required: a.required })),
  }));
}

export async function planFromTranscript(transcript: string) {
  const tier = await config.getTier();
  const caps = await api.listCapabilities();

  if (tier === "llama_local") {
    const llama = await config.getLlama();
    const cfg: LlamaConfig = { url: llama.url, model: llama.model };
    const r = await planWithLlama(cfg, { transcript, capabilities: briefCaps(caps) });
    if (r.ok && r.steps.length > 0) {
      const plan = await api.createPlan({
        transcript,
        reasoning_source: "llama_local",
        steps: r.steps,
        intent_override: r.intent,
      });
      return { plan, reasoning_source: "llama_local" as const, reasoning_reason: undefined };
    }
    // Local reasoning unavailable — DO NOT fall back to any cloud model.
    // Fall back to the rule-based parser and label it as such.
    try {
      const plan = await api.createPlan({ transcript, reasoning_source: "rule_based" });
      return {
        plan,
        reasoning_source: "rule_based" as const,
        reasoning_reason: r.reason || "local reasoning returned no usable steps",
      };
    } catch (e: any) {
      return {
        plan: undefined,
        reasoning_source: "rule_based" as const,
        reasoning_reason: `${r.reason || "llama unavailable"} · rule-based: ${e.message}`,
      };
    }
  }

  // rule_based tier
  try {
    const plan = await api.createPlan({ transcript, reasoning_source: "rule_based" });
    return { plan, reasoning_source: "rule_based" as const, reasoning_reason: undefined };
  } catch (e: any) {
    return { plan: undefined, reasoning_source: "rule_based" as const, reasoning_reason: e.message };
  }
}

function toEvidence(outcome: ExecutionOutcome): ExecutionEvidence {
  if (!outcome.reachable || !outcome.response) {
    return {
      exit_code: -1,
      stdout: "",
      stderr: outcome.reason || "gateway unreachable",
      duration_ms: 0,
      artifacts: [],
      verifications: outcome.clientVerifications,
      gateway_reachable: outcome.reachable,
    };
  }
  return {
    exit_code: outcome.response.exit_code,
    stdout: outcome.response.stdout,
    stderr: outcome.response.stderr,
    duration_ms: outcome.response.duration_ms,
    artifacts: outcome.response.artifacts ?? [],
    verifications: outcome.clientVerifications,
    gateway_reachable: true,
  };
}

export async function executePlan(plan: Plan): Promise<RunResult> {
  const evaluation = await api.evaluate(plan);
  if (evaluation.overall === "deny") {
    const denied = evaluation.decisions.find((d) => d.effect === "deny");
    const message = `Policy denied: ${denied?.reason ?? "no reason provided"}`;
    const audit = await api.createAudit({
      kind: "policy_denial",
      plan_id: plan.id,
      capability_id: denied?.capability_id,
      verdict: "denied",
      summary: message,
      tags: ["policy", "denied"],
      completed_at: new Date().toISOString(),
    });
    return {
      transcript: plan.transcript,
      reasoning_source: plan.reasoning_source as any,
      plan, evaluation, audit,
      verdict: "denied", message,
    };
  }

  if (evaluation.overall === "require_approval") {
    const pendingSteps = evaluation.decisions
      .map((d, i) => ({ d, i }))
      .filter((x) => x.d.effect === "require_approval");
    const approvalIds: string[] = [];
    for (const { d, i } of pendingSteps) {
      const step = plan.steps[i];
      const ap = await api.createApproval({
        plan_id: plan.id,
        step_index: i,
        capability_id: step.capability_id,
        args: step.args,
        reason: d.reason,
      });
      approvalIds.push(ap.id);
    }
    const audit = await api.createAudit({
      kind: "system",
      plan_id: plan.id,
      verdict: "pending",
      summary: `Awaiting owner approval for ${approvalIds.length} step(s).`,
      tags: ["approval", "pending"],
    });
    return {
      transcript: plan.transcript,
      reasoning_source: plan.reasoning_source as any,
      plan, evaluation, audit,
      requiresApproval: true, approvalIds,
      verdict: "pending",
      message: `Awaiting approval — ${approvalIds.length} step(s) held.`,
    };
  }

  // ALLOWED — execute each step through the real gateway.
  return await runApprovedPlan(plan, evaluation);
}

export async function runApprovedPlan(plan: Plan, evaluation: PolicyEvaluation): Promise<RunResult> {
  const caps = await api.listCapabilities();
  const capById = new Map(caps.map((c) => [c.id, c]));
  const gw = await config.getGateway();
  const token = await config.getGatewayToken();

  // Only executing the first step in V1 — planner rarely emits multi-step
  // plans; when it does the UX presents them one at a time.
  const step = plan.steps[0];
  const cap = capById.get(step.capability_id);
  if (!cap) {
    const message = `Unknown capability at runtime: ${step.capability_id}`;
    const audit = await api.createAudit({
      kind: "system", plan_id: plan.id, verdict: "failed", summary: message,
      tags: ["runtime", "unknown-capability"],
    });
    return {
      transcript: plan.transcript, reasoning_source: plan.reasoning_source as any,
      plan, evaluation, audit, verdict: "failed", message,
    };
  }

  const outcome = await callGateway({ url: gw.url, authToken: token }, cap, step.args, step.cwd);
  const evidence = toEvidence(outcome);
  const verdict = outcome.reachable
    ? outcome.verdict
    : "failed";
  const summary = outcome.reachable
    ? `${cap.label}: exit=${outcome.response?.exit_code} · ${outcome.verdict}`
    : `${cap.label} — ${outcome.reason}`;
  const audit = await api.createAudit({
    kind: "execution",
    plan_id: plan.id,
    capability_id: cap.id,
    args: step.args,
    verdict,
    summary,
    evidence,
    tags: ["gateway", cap.id],
    completed_at: new Date().toISOString(),
  });
  const message = outcome.reachable
    ? (verdict === "success"
        ? `Done: ${cap.label}.`
        : verdict === "partial"
          ? `${cap.label} ran but verification is incomplete.`
          : `${cap.label} failed — exit ${outcome.response?.exit_code}.`)
    : `Cannot complete ${cap.label} — ${outcome.reason}`;

  return {
    transcript: plan.transcript,
    reasoning_source: plan.reasoning_source as any,
    plan, evaluation, execution: outcome, audit,
    verdict, message,
  };
}
