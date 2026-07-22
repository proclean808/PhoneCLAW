// PlatFormula.ONE — llama.cpp / llama-server client.
//
// We are the CLIENT. We do NOT run inference. We POST to a phone-local
// llama-server HTTP endpoint (OpenAI-compatible /v1/chat/completions or the
// native /completion route). If the endpoint is unreachable we surface that
// fact — we do NOT silently fall back to a cloud model.

export interface LlamaConfig {
  url: string;         // e.g. http://127.0.0.1:8080
  model?: string;
  apiKeyOptional?: string;
}

export interface LlamaPlanRequest {
  transcript: string;
  capabilities: { id: string; label: string; description: string; args: { name: string; type: string; required: boolean }[] }[];
}

export interface LlamaPlanResponse {
  ok: boolean;
  reason?: string;
  reasoning_source: "llama_local";
  intent: string;
  steps: { capability_id: string; args: Record<string, unknown> }[];
  raw?: string;                  // the model's raw response (for the audit)
  model?: string;
  runtime_ms: number;
}

const SYSTEM_PROMPT = `You are the on-device planner for PlatFormula.ONE.
You MUST reply with strict JSON, nothing else. Do not wrap in markdown.
Given a user's transcript and a list of registered capabilities, return:
{
  "intent": "<short imperative>",
  "steps": [ { "capability_id": "<one of the ids>", "args": { ... } } ]
}
Only use capability ids from the list. Never invent capabilities.
If no capability fits, return { "intent": "unknown", "steps": [] }.`;

export async function healthCheck(cfg: LlamaConfig): Promise<{ ok: boolean; detail: string; runtime_ms: number }> {
  if (!cfg.url) return { ok: false, detail: "no url", runtime_ms: 0 };
  const start = Date.now();
  try {
    const res = await fetch(`${cfg.url.replace(/\/+$/, "")}/health`);
    return { ok: res.ok, detail: `HTTP ${res.status}`, runtime_ms: Date.now() - start };
  } catch (e: any) {
    return { ok: false, detail: e?.message || String(e), runtime_ms: Date.now() - start };
  }
}

export async function planWithLlama(
  cfg: LlamaConfig,
  req: LlamaPlanRequest,
): Promise<LlamaPlanResponse> {
  const start = Date.now();
  if (!cfg.url) {
    return { ok: false, reason: "llama-server URL not configured", reasoning_source: "llama_local",
             intent: "", steps: [], runtime_ms: 0 };
  }

  const capBrief = req.capabilities.map((c) =>
    `- ${c.id}: ${c.label} — args: ${c.args.map((a) => `${a.name}:${a.type}${a.required ? "" : "?"}`).join(", ") || "(none)"}`,
  ).join("\n");

  const body = {
    model: cfg.model || "local",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "system", content: `Capabilities:\n${capBrief}` },
      { role: "user", content: req.transcript },
    ],
    temperature: 0.1,
    max_tokens: 512,
    response_format: { type: "json_object" },
  };

  let res: Response;
  try {
    res = await fetch(`${cfg.url.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.apiKeyOptional ? { authorization: `Bearer ${cfg.apiKeyOptional}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch (e: any) {
    return {
      ok: false,
      reason: `llama-server unreachable: ${e?.message || String(e)}`,
      reasoning_source: "llama_local", intent: "", steps: [],
      runtime_ms: Date.now() - start,
    };
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return {
      ok: false,
      reason: `llama-server HTTP ${res.status}: ${txt.slice(0, 400)}`,
      reasoning_source: "llama_local", intent: "", steps: [],
      runtime_ms: Date.now() - start,
    };
  }

  const j = await res.json();
  const raw: string = j.choices?.[0]?.message?.content ?? "";
  let parsed: any;
  try { parsed = JSON.parse(raw); }
  catch {
    return {
      ok: false,
      reason: `model returned non-JSON: ${raw.slice(0, 200)}`,
      reasoning_source: "llama_local", intent: "", steps: [], raw,
      runtime_ms: Date.now() - start,
    };
  }

  if (!Array.isArray(parsed?.steps)) {
    return {
      ok: false, reason: "model JSON missing 'steps' array",
      reasoning_source: "llama_local", intent: parsed?.intent || "", steps: [], raw,
      runtime_ms: Date.now() - start,
    };
  }

  // Sanity-filter: only accept steps whose capability_id is in the registry.
  const valid = new Set(req.capabilities.map((c) => c.id));
  const steps = parsed.steps.filter((s: any) => typeof s?.capability_id === "string" && valid.has(s.capability_id))
    .map((s: any) => ({ capability_id: s.capability_id, args: s.args ?? {} }));

  return {
    ok: true,
    reasoning_source: "llama_local",
    intent: parsed.intent || "unknown",
    steps,
    raw,
    model: j.model,
    runtime_ms: Date.now() - start,
  };
}
