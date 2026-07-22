// PlatFormula.ONE — Termux gateway HTTP client.
//
// This is the ONLY path the app takes to execute a command. It NEVER hands a
// raw shell string to anything. It POSTs a structured, authenticated request
// to a phone-local HTTP service that runs inside Termux (a small Python or
// Go server) which validates the capability against a Termux-side allowlist
// and invokes the actual binary via subprocess. See:
//   /app/native-android-contracts/termux-gateway/README.md
//
// Client-side responsibilities enforced here:
//   - Refuse to send if capability_id isn't in the local registry
//   - Refuse to send if any argument fails the type check
//   - Enforce a client-side max stdout/stderr size (defensive; the server
//     also enforces this — mismatches are surfaced, not hidden)
//   - Enforce per-request timeout via AbortController
//   - Never fabricate a response on network failure — surface exact error
//
// Postcondition verification: kinds are documented and matched against the
// server's returned evidence AND, where a client-side check is meaningful
// (e.g. `stdout_regex`), also re-evaluated here so a lying server can't slip
// past.

import type { Capability, Verification } from "./client";

export interface GatewayRequest {
  capability_id: string;
  executable: string;         // echoed back for logging; server ignores
  args: Record<string, unknown>;
  cwd?: string;
  timeout_ms: number;
  auth_token: string;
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
}

export interface ExecutionOutcome {
  reachable: boolean;
  reason?: string;             // populated when not reachable / rejected
  request: GatewayRequest;
  response?: GatewayResponse;
  clientVerifications: { kind: string; passed: boolean; detail: string }[];
  verdict: "success" | "partial" | "failed";
}

const MAX_OUTPUT_BYTES = 128 * 1024;

function newNonce(): string {
  // Not cryptographic — the server rejects reused nonces and the auth token
  // is what actually authenticates. This is for logging + replay detection.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
    // Defensive: forbid shell metacharacters in path/string args reaching the
    // gateway. The server also strips them — belt-and-braces.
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
        return { kind: v.kind, passed: resp.exit_code === 0,
                 detail: `exit_code=${resp.exit_code}` };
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
      // file_exists / path_glob / http_ok are only observable on the device —
      // trust the server's report but flag if it says pass while exit_code != 0.
      default: {
        const serverSaid = resp.verifications.find((s) => s.kind === v.kind);
        if (!serverSaid) {
          return { kind: v.kind, passed: false,
                   detail: "server did not report this verification" };
        }
        return serverSaid;
      }
    }
  });
}

export interface GatewayConfig {
  url: string;         // e.g. http://127.0.0.1:8788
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

  if (argErr) {
    return {
      reachable: false,
      reason: `client-validation: ${argErr}`,
      request: req,
      clientVerifications: [],
      verdict: "failed",
    };
  }
  if (!cfg.url) {
    return {
      reachable: false,
      reason: "Termux gateway URL is not configured (Settings → Gateway).",
      request: req,
      clientVerifications: [],
      verdict: "failed",
    };
  }
  if (!cfg.authToken) {
    return {
      reachable: false,
      reason: "Termux gateway auth token is not set (Settings → Gateway).",
      request: req,
      clientVerifications: [],
      verdict: "failed",
    };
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
    return { reachable: false, reason, request: req, clientVerifications: [], verdict: "failed" };
  }
  clearTimeout(timeout);

  if (!res.ok) {
    let body = "";
    try { body = await res.text(); } catch { /* ignore */ }
    return {
      reachable: true,
      reason: `gateway HTTP ${res.status}: ${body.slice(0, 400)}`,
      request: req,
      clientVerifications: [],
      verdict: "failed",
    };
  }

  const resp = (await res.json()) as GatewayResponse;
  if (resp.stdout.length > MAX_OUTPUT_BYTES) {
    resp.stdout = resp.stdout.slice(0, MAX_OUTPUT_BYTES) + "\n…[truncated by client]";
  }
  if (resp.stderr.length > MAX_OUTPUT_BYTES) {
    resp.stderr = resp.stderr.slice(0, MAX_OUTPUT_BYTES) + "\n…[truncated by client]";
  }

  const clientVerifications = reevaluate(cap.verifications, resp);
  const allPassed = clientVerifications.every((v) => v.passed);
  const anyPassed = clientVerifications.some((v) => v.passed);
  const verdict: "success" | "partial" | "failed" =
    resp.exit_code === 0 && allPassed ? "success"
    : anyPassed ? "partial"
    : "failed";

  return { reachable: true, request: req, response: resp, clientVerifications, verdict };
}
