// PlatFormula.ONE — planner orchestration (multi-step).
//
// Full vertical slice:
//   transcript
//     └─ plan (llama_local | rule_based)
//         └─ policy eval (all steps, one call)
//             └─ approval hold (creates approvals for require_approval steps)
//                 └─ per-step: gateway call → verification → audit record
//                 └─ halts on the first failed step; DENIED never runs
//
// Every audit record carries the full outbound request payload (with the
// token redacted to a stable hash prefix) AND the raw response body, so the
// trail proves what actually crossed the wire. When reasoning is llama_local
// the reasoning trace (request+response) is stored in a separate audit
// record tagged reasoning so both halves of the pipeline are auditable.

import { api, Capability, Plan, PolicyEvaluation, ExecutionEvidence } from "@/src/api/client";
import { callGateway, ExecutionOutcome } from "@/src/api/termuxGateway";
import { planWithLlama, LlamaConfig, LlamaPlanResponse } from "@/src/api/llamaClient";
import { selectRelevantSkills, renderMemoryBlock, SelectedMemory } from "@/src/memory";
import { isMemoryCapability, executeMemoryStep, markSkillsUsed } from "@/src/memoryActions";
import { config } from "@/src/state/config";

export interface RunResult {
  transcript: string;
  reasoning_source: "llama_local" | "rule_based";
  reasoning_reason?: string;
  reasoning_audit_id?: string;      // audit id of the reasoning record when llama_local
  plan?: Plan;
  evaluation?: PolicyEvaluation;
  requiresApproval?: boolean;
  approvalIds?: string[];
  stepOutcomes: {
    step_index: number;
    capability_id: string;
    outcome?: ExecutionOutcome;
    audit_id?: string;
    verdict: "success" | "partial" | "failed" | "denied" | "pending" | "skipped";
    message: string;
  }[];
  verdict: "success" | "partial" | "failed" | "denied" | "pending";
  message: string;
  /** Slugs of the skills that informed this plan, reinforced on success. */
  memorySlugs?: string[];
}

function briefCaps(caps: Capability[]) {
  return caps.map((c) => ({
    id: c.id,
    label: c.label,
    description: c.description,
    args: c.args.map((a) => ({ name: a.name, type: a.type, required: a.required })),
  }));
}

/**
 * Pull the skills memory that bears on this transcript.
 *
 * A memory lookup must never be able to stop a command from running: if the
 * store is unreachable the assistant proceeds without it and says so, rather
 * than failing a request the gateway could have served.
 */
async function gatherMemory(transcript: string): Promise<{ selected: SelectedMemory; error?: string }> {
  try {
    const skills = await api.listSkills();
    return { selected: selectRelevantSkills(transcript, skills) };
  } catch (e: any) {
    return {
      selected: { skills: [], rationale: [], truncated: false },
      error: e?.message || String(e),
    };
  }
}

async function recordReasoningAudit(transcript: string, r: LlamaPlanResponse,
                                    memory?: SelectedMemory): Promise<string | undefined> {
  try {
    const rec = await api.createAudit({
      kind: "system",
      verdict: r.ok ? "success" : "failed",
      summary: r.ok
        ? `llama_local produced ${r.steps.length} step(s) in ${r.runtime_ms}ms — intent="${r.intent}"`
        : `llama_local: ${r.reason ?? "no plan"}`,
      tags: ["reasoning", "llama_local"],
      args: {
        // Store the full transaction so the audit is genuinely useful:
        url: r.url,
        http_status: r.http_status,
        model: r.model,
        runtime_ms: r.runtime_ms,
        request_body: r.request_body,
        response_body: r.response_body,
        raw_completion: r.raw,
        // Which memory shaped this plan, and why it was picked. Without this
        // the audit cannot explain why the assistant chose what it chose.
        memory_used: memory?.rationale ?? [],
        memory_truncated: memory?.truncated ?? false,
      } as any,
      completed_at: new Date().toISOString(),
    });
    return rec.id;
  } catch { return undefined; }
}

export async function planFromTranscript(transcript: string) {
  const tier = await config.getTier();
  const caps = await api.listCapabilities();

  if (tier === "llama_local") {
    const llama = await config.getLlama();
    const cfg: LlamaConfig = { url: llama.url, model: llama.model };
    const { selected, error: memoryError } = await gatherMemory(transcript);
    const r = await planWithLlama(cfg, {
      transcript,
      capabilities: briefCaps(caps),
      memory: renderMemoryBlock(selected.skills),
    });
    if (memoryError) r.reason = `${r.reason ? r.reason + " · " : ""}memory unavailable: ${memoryError}`;
    const reasoning_audit_id = await recordReasoningAudit(transcript, r, selected);
    if (r.ok && r.steps.length > 0) {
      const plan = await api.createPlan({
        transcript,
        reasoning_source: "llama_local",
        steps: r.steps,
        intent_override: r.intent,
      });
      return { plan, reasoning_source: "llama_local" as const, reasoning_reason: undefined,
               reasoning_audit_id, memorySlugs: selected.skills.map((s) => s.slug) };
    }
    try {
      const plan = await api.createPlan({ transcript, reasoning_source: "rule_based" });
      return { plan, reasoning_source: "rule_based" as const,
               reasoning_reason: r.reason || "local reasoning returned no usable steps",
               reasoning_audit_id, memorySlugs: [] as string[] };
    } catch (e: any) {
      return { plan: undefined, reasoning_source: "rule_based" as const,
               reasoning_reason: `${r.reason || "llama unavailable"} · rule-based: ${e.message}`,
               reasoning_audit_id, memorySlugs: [] as string[] };
    }
  }

  try {
    const plan = await api.createPlan({ transcript, reasoning_source: "rule_based" });
    return { plan, reasoning_source: "rule_based" as const, reasoning_reason: undefined,
             memorySlugs: [] as string[] };
  } catch (e: any) {
    return { plan: undefined, reasoning_source: "rule_based" as const, reasoning_reason: e.message,
             memorySlugs: [] as string[] };
  }
}

function toEvidence(outcome: ExecutionOutcome): ExecutionEvidence {
  const base: ExecutionEvidence = {
    exit_code: outcome.response?.exit_code ?? -1,
    stdout: outcome.response?.stdout ?? "",
    stderr: outcome.response?.stderr ?? (outcome.reason ?? ""),
    duration_ms: outcome.response?.duration_ms ?? 0,
    artifacts: outcome.response?.artifacts ?? [],
    verifications: outcome.clientVerifications,
    gateway_reachable: outcome.reachable,
    gateway_url: outcome.gateway_url,
    request_payload: outcome.requestForAudit,
    response_payload: outcome.responseForAudit,
  };
  return base;
}

export async function executePlan(plan: Plan, memorySlugs: string[] = []): Promise<RunResult> {
  const evaluation = await api.evaluate(plan);
  const stepOutcomes: RunResult["stepOutcomes"] = [];

  if (evaluation.overall === "deny") {
    const denied = evaluation.decisions.find((d) => d.effect === "deny");
    const message = `Policy denied: ${denied?.reason ?? "no reason provided"}`;
    await api.createAudit({
      kind: "policy_denial",
      plan_id: plan.id,
      capability_id: denied?.capability_id,
      verdict: "denied",
      summary: message,
      tags: ["policy", "denied"],
      completed_at: new Date().toISOString(),
    });
    for (let i = 0; i < plan.steps.length; i++) {
      stepOutcomes.push({
        step_index: i,
        capability_id: plan.steps[i].capability_id,
        verdict: "denied",
        message: evaluation.decisions[i]?.reason ?? "denied",
      });
    }
    return {
      transcript: plan.transcript,
      reasoning_source: plan.reasoning_source as any,
      plan, evaluation, stepOutcomes,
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
    await api.createAudit({
      kind: "system",
      plan_id: plan.id,
      verdict: "pending",
      summary: `Awaiting owner approval for ${approvalIds.length} step(s).`,
      tags: ["approval", "pending"],
    });
    for (let i = 0; i < plan.steps.length; i++) {
      const dec = evaluation.decisions[i];
      stepOutcomes.push({
        step_index: i,
        capability_id: plan.steps[i].capability_id,
        verdict: dec?.effect === "require_approval" ? "pending" : "skipped",
        message: dec?.reason ?? "",
      });
    }
    return {
      transcript: plan.transcript,
      reasoning_source: plan.reasoning_source as any,
      plan, evaluation, stepOutcomes,
      requiresApproval: true, approvalIds,
      verdict: "pending",
      message: `Awaiting approval — ${approvalIds.length} step(s) held.`,
    };
  }

  return await runApprovedPlan(plan, evaluation, memorySlugs);
}

export async function runApprovedPlan(plan: Plan, evaluation: PolicyEvaluation,
                                      memorySlugs: string[] = []): Promise<RunResult> {
  const caps = await api.listCapabilities();
  const capById = new Map(caps.map((c) => [c.id, c]));
  const gw = await config.getGateway();
  const token = await config.getGatewayToken();

  const stepOutcomes: RunResult["stepOutcomes"] = [];
  let overall: "success" | "partial" | "failed" = "success";
  let firstFailIdx = -1;

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    const cap = capById.get(step.capability_id);
    if (!cap) {
      const msg = `Unknown capability at runtime: ${step.capability_id}`;
      const audit = await api.createAudit({
        kind: "system", plan_id: plan.id, verdict: "failed", summary: msg,
        tags: ["runtime", "unknown-capability"],
      });
      stepOutcomes.push({ step_index: i, capability_id: step.capability_id, audit_id: audit.id,
                          verdict: "failed", message: msg });
      overall = "failed"; firstFailIdx = i; break;
    }

    // Memory capabilities write to the skills store, not to a shell, so they
    // never touch the gateway. They still go through planning, policy and
    // audit like anything else — the execution substrate is the only thing
    // that differs.
    if (isMemoryCapability(cap.id)) {
      const mem = await executeMemoryStep(cap.id, step.args);
      const audit = await api.createAudit({
        kind: "execution",
        plan_id: plan.id,
        capability_id: cap.id,
        args: step.args,
        verdict: mem.verdict,
        summary: `[${i + 1}/${plan.steps.length}] ${cap.label}: ${mem.message}`,
        tags: ["memory", cap.id, `step-${i}`],
        completed_at: new Date().toISOString(),
      });
      stepOutcomes.push({
        step_index: i, capability_id: cap.id, audit_id: audit.id,
        verdict: mem.verdict, message: mem.message,
      });
      if (mem.verdict === "failed") { overall = "failed"; firstFailIdx = i; break; }
      continue;
    }

    const outcome = await callGateway({ url: gw.url, authToken: token }, cap, step.args, step.cwd);
    const evidence = toEvidence(outcome);
    const stepVerdict = outcome.reachable ? outcome.verdict : "failed";
    const summary = outcome.reachable
      ? `[${i+1}/${plan.steps.length}] ${cap.label}: exit=${outcome.response?.exit_code} · ${outcome.verdict}`
      : `[${i+1}/${plan.steps.length}] ${cap.label} — ${outcome.reason}`;
    const audit = await api.createAudit({
      kind: "execution",
      plan_id: plan.id,
      capability_id: cap.id,
      args: step.args,
      verdict: stepVerdict,
      summary,
      evidence,
      tags: ["gateway", cap.id, `step-${i}`],
      completed_at: new Date().toISOString(),
    });
    stepOutcomes.push({
      step_index: i, capability_id: cap.id, outcome, audit_id: audit.id,
      verdict: stepVerdict,
      message: outcome.reachable
        ? (stepVerdict === "success" ? `Done.` :
           stepVerdict === "partial" ? `Ran but verification incomplete.` :
                                       `Exit ${outcome.response?.exit_code}.`)
        : (outcome.reason ?? "unreachable"),
    });

    if (stepVerdict === "failed") { overall = "failed"; firstFailIdx = i; break; }
    if (stepVerdict === "partial" && overall === "success") overall = "partial";
  }

  // Skipped-tail records for steps we never reached
  if (firstFailIdx >= 0) {
    for (let i = firstFailIdx + 1; i < plan.steps.length; i++) {
      stepOutcomes.push({ step_index: i, capability_id: plan.steps[i].capability_id,
                          verdict: "skipped", message: "not attempted — earlier step failed" });
    }
  }

  const message = overall === "success"
    ? `Completed ${plan.steps.length} step(s).`
    : overall === "partial"
      ? `Completed with warnings across ${plan.steps.length} step(s).`
      : `Halted at step ${firstFailIdx + 1}/${plan.steps.length}.`;

  // Reinforce only on a clean run. Counting a skill as "used" when the plan it
  // shaped failed would teach the ranking exactly the wrong lesson.
  if (overall === "success" && memorySlugs.length > 0) {
    await markSkillsUsed(memorySlugs);
  }

  return {
    transcript: plan.transcript,
    reasoning_source: plan.reasoning_source as any,
    plan, evaluation, stepOutcomes,
    verdict: overall,
    message,
    memorySlugs,
  };
}
