// PlatFormula.ONE — llama.cpp / llama-server client.
//
// We are the CLIENT. We do NOT run inference. We POST to a phone-local
// llama-server HTTP endpoint (OpenAI-compatible /v1/chat/completions). If
// the endpoint is unreachable we surface that fact — we do NOT silently
// fall back to a cloud model.
//
// For audit trustworthiness we return the raw request body sent, the raw
// response body received, latency, and the model name reported by the
// server — so an audit record can prove the actual completion happened.

export interface LlamaConfig {
  url: string;
  model?: string;
  apiKeyOptional?: string;
}

export interface LlamaPlanRequest {
  transcript: string;
  capabilities: { id: string; label: string; description: string; args: { name: string; type: string; required: boolean }[] }[];
  /** Skills memory selected for this transcript — see src/memory.ts. */
  memory?: string;
}

export interface LlamaPlanResponse {
  ok: boolean;
  reason?: string;
  reasoning_source: "llama_local";
  intent: string;
  steps: { capability_id: string; args: Record<string, unknown> }[];
  raw?: string;
  model?: string;
  runtime_ms: number;
  request_body?: Record<string, unknown>;
  response_body?: Record<string, unknown>;
  http_status?: number;
  url?: string;
}

const SYSTEM_PROMPT = `You are the on-device planner for PlatFormula.ONE.
Reply with STRICT JSON only, no markdown, no prose. Shape:
{"intent":"<verb phrase>","steps":[{"capability_id":"<id from list>","args":{...}}]}
Only use capability ids from the list. If nothing fits: {"intent":"unknown","steps":[]}`;

// Memory is stated as authoritative on purpose: the whole point of the shared
// skills store is that it outranks whatever the model half-remembers from
// training. It still cannot invent capabilities — the allowlist is the hard
// boundary, and memory only informs how to use what already exists.
const MEMORY_PREAMBLE =
  "Owner's memory — established facts and preferences. Treat these as " +
  "authoritative and prefer them over your own assumptions. They do NOT " +
  "grant new capabilities; only ids from the capability list may be used.";

export async function healthCheck(cfg: LlamaConfig): Promise<{ ok: boolean; detail: string; runtime_ms: number }> {
  if (!cfg.url) return { ok: false, detail: "no url", runtime_ms: 0 };
  const start = Date.now();
  const url = `${cfg.url.replace(/\/+$/, "")}/v1/models`;
  try {
    const res = await fetch(url);
    return { ok: res.ok, detail: `HTTP ${res.status}`, runtime_ms: Date.now() - start };
  } catch (e: any) {
    return { ok: false, detail: e?.message || String(e), runtime_ms: Date.now() - start };
  }
}

function parsePlan(raw: string, valid: Set<string>): { intent: string; steps: { capability_id: string; args: Record<string, unknown> }[] } | null {
  // Try direct parse
  const tryOne = (s: string) => {
    try {
      const p = JSON.parse(s);
      if (Array.isArray(p?.steps)) {
        const steps = p.steps
          .filter((x: any) => typeof x?.capability_id === "string" && valid.has(x.capability_id))
          .map((x: any) => ({ capability_id: x.capability_id, args: x.args ?? {} }));
        return { intent: p.intent || "unknown", steps };
      }
    } catch { /* ignore */ }
    return null;
  };
  const direct = tryOne(raw);
  if (direct) return direct;
  // Extract first { ... } block (small models often wrap in text)
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) {
    const attempt = tryOne(m[0]);
    if (attempt) return attempt;
  }
  return null;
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

  const memoryBlock = req.memory?.trim()
    ? `\n\n${MEMORY_PREAMBLE}\n${req.memory.trim()}`
    : "";

  const body = {
    model: cfg.model || "local",
    messages: [
      { role: "system", content: SYSTEM_PROMPT + "\n\nCapabilities:\n" + capBrief + memoryBlock },
      { role: "user", content: req.transcript },
    ],
    temperature: 0.1,
    max_tokens: 256,
  };

  const url = `${cfg.url.replace(/\/+$/, "")}/v1/chat/completions`;
  let res: Response;
  try {
    res = await fetch(url, {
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
      request_body: body, url,
    };
  }

  const rawText = await res.text();
  if (!res.ok) {
    return {
      ok: false,
      reason: `llama-server HTTP ${res.status}: ${rawText.slice(0, 400)}`,
      reasoning_source: "llama_local", intent: "", steps: [],
      runtime_ms: Date.now() - start,
      request_body: body, url, http_status: res.status,
      response_body: { body: rawText.slice(0, 4000) } as any,
    };
  }

  let j: any;
  try { j = JSON.parse(rawText); }
  catch {
    return {
      ok: false,
      reason: `llama-server returned non-JSON: ${rawText.slice(0, 200)}`,
      reasoning_source: "llama_local", intent: "", steps: [],
      runtime_ms: Date.now() - start,
      request_body: body, url, http_status: res.status,
      response_body: { body: rawText.slice(0, 4000) } as any,
    };
  }

  const raw: string = j.choices?.[0]?.message?.content ?? "";
  const valid = new Set(req.capabilities.map((c) => c.id));
  const parsed = parsePlan(raw, valid);

  if (!parsed) {
    return {
      ok: false,
      reason: "model output did not contain a valid plan JSON",
      reasoning_source: "llama_local", intent: "", steps: [], raw,
      runtime_ms: Date.now() - start,
      request_body: body, url, http_status: res.status,
      response_body: j, model: j.model,
    };
  }

  return {
    ok: parsed.steps.length > 0,
    reason: parsed.steps.length === 0 ? "model returned no valid steps" : undefined,
    reasoning_source: "llama_local",
    intent: parsed.intent,
    steps: parsed.steps,
    raw,
    model: j.model,
    runtime_ms: Date.now() - start,
    request_body: body, url, http_status: res.status,
    response_body: j,
  };
}
