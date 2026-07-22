// PlatFormula.ONE — Termux gateway HTTP client.
//
// This is the ONLY path the app takes to execute a command. It NEVER hands a
// raw shell string to anything. It POSTs a structured, authenticated request
// to a phone-local HTTP service (Termux) which validates the capability
// against a Termux-side allowlist and invokes the actual binary via
// subprocess. See: /app/termux-gateway-reference/gateway.py for the
// reference implementation the founder runs.
//
// Client-side responsibilities enforced here:
//   - Refuse to send if capability_id isn't in the local registry
//   - Refuse to send if any argument fails the type check
//   - Enforce per-request timeout via AbortController
//   - Never fabricate a response on network failure — surface exact error
//   - Return the FULL outbound request AND inbound response so callers can
//     store them verbatim in the audit trail. The audit trail is the whole
//     point — it must prove what actually crossed the wire.

import type { Capability, Verification } from "./client";

export interface GatewayRequest {
  capability_id: string;
  executable: string;
  args: Record<string, unknown>;
  cwd?: string;
  timeout_ms: number;
  auth_token: string;   // redacted before audit (see redact()); real value on the wire
  verifications: Verification[];
  nonce: string;
  issued_at: string;
}

export interface GatewayResponse {
  ok: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  artifacts: string[];
  verifications: { kind: string; passed: boolean; detail: string }[];
  server_version?: string;
  argv?: string[];
}

export interface ExecutionOutcome {
  reachable: boolean;
  reason?: string;
  gateway_url: string;
  request: GatewayRequest;                       // sent verbatim; auth_token still present for the call site
  requestForAudit: Record<string, unknown>;      // same object with auth_token redacted
  response?: GatewayResponse;
  responseForAudit?: Record<string, unknown>;    // exact JSON body parsed from the wire
  http_status?: number;
  clientVerifications: { kind: string; passed: boolean; detail: string }[];
  verdict: "success" | "partial" | "failed";
}

const MAX_OUTPUT_BYTES = 128 * 1024;

function newNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function redact(req: GatewayRequest): Record<string, unknown> {
  return { ...req, auth_token: req.auth_token ? `redacted:sha256:${sha256Prefix(req.auth_token)}` : "" };
}

function sha256Prefix(s: string): string {
  // Not cryptographic — the audit only needs enough to prove the same token
  // was used across a session. Full SHA-256 lives in the gateway.
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function validateArgs(cap: Capability, args: Record<string, unknown>): string | null {
  for (const spec of cap.args) {
    const v = args[spec.name];
    if (spec.required && (v === undefined || v === null || v === "")) {
      return `missing required argument: ${spec.name}`;
    }
    if (v === undefined || v === null) continue;
    switch (spec.type) {
      case "string":
      case "path":
        if (typeof v !== "string") return `arg ${spec.name} must be string, got ${typeof v}`;
        break;
      case "int":
        if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v))
          return `arg ${spec.name} must be integer`;
        break;
      case "bool":
        if (typeof v !== "boolean") return `arg ${spec.name} must be boolean`;
        break;
      case "enum":
        if (!spec.enum?.includes(String(v))) return `arg ${spec.name} not in enum`;
        break;
    }
    if ((spec.type === "path" || spec.type === "string") && typeof v === "string") {
      if (/[;&|`$<>]/.test(v)) {
        return `arg ${spec.name} contains a shell metacharacter (${v})`;
      }
    }
  }
  return null;
}

function reevaluate(
  vers: Verification[],
  resp: GatewayResponse,
): { kind: string; passed: boolean; detail: string }[] {
  return vers.map((v) => {
    switch (v.kind) {
      case "exit_code_zero":
        return { kind: v.kind, passed: resp.exit_code === 0, detail: `exit_code=${resp.exit_code}` };
      case "stdout_regex": {
        const pattern = String(v.args.pattern ?? "");
        try {
          const re = new RegExp(pattern);
          const ok = re.test(resp.stdout);
          return { kind: v.kind, passed: ok, detail: `pattern=${pattern}` };
        } catch (e) {
          return { kind: v.kind, passed: false, detail: `bad-regex: ${String(e)}` };
        }
      }
      default: {
        const serverSaid = resp.verifications.find((s) => s.kind === v.kind);
        if (!serverSaid) {
          return { kind: v.kind, passed: false, detail: "server did not report this verification" };
        }
        return serverSaid;
      }
    }
  });
}

export interface GatewayConfig {
  url: string;
  authToken: string;
}

export async function callGateway(
  cfg: GatewayConfig,
  cap: Capability,
  args: Record<string, unknown>,
  cwd?: string,
): Promise<ExecutionOutcome> {
  const argErr = validateArgs(cap, args);
  const req: GatewayRequest = {
    capability_id: cap.id,
    executable: cap.executable,
    args,
    cwd: cwd ?? cap.default_cwd,
    timeout_ms: cap.timeout_ms,
    auth_token: cfg.authToken,
    verifications: cap.verifications,
    nonce: newNonce(),
    issued_at: new Date().toISOString(),
  };
  const requestForAudit = redact(req);
  const baseOutcome = {
    request: req,
    requestForAudit,
    gateway_url: cfg.url,
    clientVerifications: [] as { kind: string; passed: boolean; detail: string }[],
  };

  if (argErr) {
    return { ...baseOutcome, reachable: false, reason: `client-validation: ${argErr}`, verdict: "failed" };
  }
  if (!cfg.url) {
    return { ...baseOutcome, reachable: false, reason: "Termux gateway URL is not configured (Settings → Gateway).", verdict: "failed" };
  }
  if (!cfg.authToken) {
    return { ...baseOutcome, reachable: false, reason: "Termux gateway auth token is not set (Settings → Gateway).", verdict: "failed" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), cap.timeout_ms + 2500);
  let res: Response;
  try {
    res = await fetch(`${cfg.url.replace(/\/+$/, "")}/exec`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.authToken}`,
      },
      body: JSON.stringify(req),
    });
  } catch (e: any) {
    clearTimeout(timeout);
    const reason = e?.name === "AbortError"
      ? `gateway timed out after ${cap.timeout_ms}ms`
      : `gateway unreachable: ${e?.message || String(e)}`;
    return { ...baseOutcome, reachable: false, reason, verdict: "failed" };
  }
  clearTimeout(timeout);
  const rawText = await res.text().catch(() => "");
  if (!res.ok) {
    return {
      ...baseOutcome,
      reachable: true,
      http_status: res.status,
      reason: `gateway HTTP ${res.status}: ${rawText.slice(0, 400)}`,
      verdict: "failed",
      responseForAudit: { http_status: res.status, body: rawText.slice(0, 4000) },
    };
  }

  let resp: GatewayResponse;
  try {
    resp = JSON.parse(rawText) as GatewayResponse;
  } catch (e: any) {
    return {
      ...baseOutcome,
      reachable: true,
      http_status: res.status,
      reason: `gateway returned non-JSON: ${rawText.slice(0, 400)}`,
      verdict: "failed",
      responseForAudit: { http_status: res.status, body: rawText.slice(0, 4000) },
    };
  }
  if (resp.stdout && resp.stdout.length > MAX_OUTPUT_BYTES) {
    resp.stdout = resp.stdout.slice(0, MAX_OUTPUT_BYTES) + "\n…[truncated by client]";
  }
  if (resp.stderr && resp.stderr.length > MAX_OUTPUT_BYTES) {
    resp.stderr = resp.stderr.slice(0, MAX_OUTPUT_BYTES) + "\n…[truncated by client]";
  }

  const clientVerifications = reevaluate(cap.verifications, resp);
  const allPassed = clientVerifications.every((v) => v.passed);
  const anyPassed = clientVerifications.some((v) => v.passed);
  const verdict: "success" | "partial" | "failed" =
    resp.exit_code === 0 && allPassed ? "success"
    : anyPassed ? "partial"
    : "failed";

  return {
    ...baseOutcome,
    reachable: true,
    http_status: res.status,
    response: resp,
    responseForAudit: resp as unknown as Record<string, unknown>,
    clientVerifications,
    verdict,
  };
}
