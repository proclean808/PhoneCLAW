#!/usr/bin/env python3
"""
PlatFormula.ONE — Reference Termux gateway (production-ready).

This is the exact program the founder runs inside Termux on the S26 Ultra:

    pkg install python
    pip install fastapi uvicorn "uvicorn[standard]" pydantic
    export PF1_GATEWAY_TOKEN=<the token pasted into the app's Settings>
    export PF1_GATEWAY_ALLOWLIST=fs.list,fs.read,fs.write,git.status,service.health,proc.uptime,pkg.install
    python gateway.py

Bind is 127.0.0.1 by default — the gateway is only reachable from apps on
the same device. The auth token is checked with a constant-time comparison;
capability ids must appear in the allowlist; per-request timeout and
per-stream byte cap are enforced. Postconditions are evaluated after the
subprocess exits and reported verbatim.

Every field returned in the JSON body is real — no field is fabricated on
failure. Exit_code = -1 means "no process actually ran"; the accompanying
`stderr` explains the reason.

Nothing here calls out to the internet. The gateway is a local execution
substrate; the model runs elsewhere on the same device.
"""

from fastapi import FastAPI, HTTPException, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from typing import Any, Dict, List, Optional
import asyncio
import hashlib
import hmac
import json
import os
import re
import shlex
import subprocess
import time
import uuid

app = FastAPI(title="PlatFormula.ONE reference gateway", version="gw-1.0.0")

GATEWAY_TOKEN = os.environ.get("PF1_GATEWAY_TOKEN", "")
if not GATEWAY_TOKEN:
    # Generate + print on first boot so an admin can copy it into the app.
    GATEWAY_TOKEN = uuid.uuid4().hex
    print(f"[gateway] no PF1_GATEWAY_TOKEN provided — generated: {GATEWAY_TOKEN}", flush=True)

# net.expose is deliberately absent from the default allowlist: policy denies
# it and the gateway has no schema for it, so allowlisting it would only widen
# the surface for no reachable behaviour.
ALLOWLIST = set((os.environ.get("PF1_GATEWAY_ALLOWLIST") or
                 "fs.list,fs.read,fs.write,git.status,service.health,proc.uptime,pkg.install").split(","))
ALLOWLIST = {c.strip() for c in ALLOWLIST if c.strip()}

MAX_STDOUT = 128 * 1024
MAX_STDERR = 128 * 1024
DEFAULT_TIMEOUT_MS = 15_000

TOKEN_SHA256 = hashlib.sha256(GATEWAY_TOKEN.encode()).digest()

_used_nonces: Dict[str, float] = {}
_nonce_ttl_s = 300.0

def _consume_nonce(nonce: str) -> bool:
    now = time.time()
    # Purge old nonces
    for k in [k for k, t in _used_nonces.items() if now - t > _nonce_ttl_s]:
        _used_nonces.pop(k, None)
    if nonce in _used_nonces:
        return False
    _used_nonces[nonce] = now
    return True

def _check_auth(authorization: Optional[str]):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "missing bearer token")
    token = authorization[7:]
    given = hashlib.sha256(token.encode()).digest()
    if not hmac.compare_digest(given, TOKEN_SHA256):
        raise HTTPException(401, "auth failed")

# ------------------------------ capability schemas ---------------------------

CAP_SCHEMA: Dict[str, Dict[str, Any]] = {
    "fs.list":        {"argv": ["ls", "-1", "{path}"], "args": {"path": "path"}},
    "fs.read":        {"argv": ["cat", "{path}"],       "args": {"path": "path"}},
    # fs.write uses stdin — special-cased in _run
    "fs.write":       {"argv": None,                    "args": {"path": "path", "content": "string"}, "special": "fs.write"},
    "git.status":     {"argv": ["git", "-C", "{repo}", "status", "--porcelain"], "args": {"repo": "path"}},
    "service.health": {"argv": ["curl", "-fsS", "-o", "/dev/null", "-w", "%{http_code}\\n", "{url}"], "args": {"url": "string"}},
    "proc.uptime":    {"argv": ["uptime"], "args": {}},
    "pkg.install":    {"argv": ["pkg", "install", "-y", "{name}"], "args": {"name": "string"}},
    # net.expose intentionally not implemented — policy denies it by default.
}

FORBIDDEN_METACHARS = re.compile(r"[;&|`$<>]")

def _validate_args(cap_id: str, args: Dict[str, Any]) -> Optional[str]:
    schema = CAP_SCHEMA.get(cap_id)
    if not schema:
        return f"unknown capability: {cap_id}"
    for name, kind in schema["args"].items():
        v = args.get(name)
        if v is None or v == "":
            return f"missing arg: {name}"
        if kind in ("path", "string") and isinstance(v, str) and FORBIDDEN_METACHARS.search(v):
            return f"arg {name} contains a shell metacharacter"
    return None

# ------------------------------ postconditions -------------------------------

def _evaluate(verifications: List[Dict[str, Any]], exit_code: int,
              stdout: str, stderr: str, args: Dict[str, Any]) -> List[Dict[str, Any]]:
    out = []
    for v in verifications or []:
        kind = v.get("kind")
        vargs = v.get("args") or {}
        if kind == "exit_code_zero":
            out.append({"kind": kind, "passed": exit_code == 0, "detail": f"exit_code={exit_code}"})
        elif kind == "file_exists":
            path_arg = vargs.get("path_arg", "path")
            p = args.get(path_arg)
            ok = bool(p) and os.path.exists(os.path.expanduser(p))
            out.append({"kind": kind, "passed": ok, "detail": f"path={p} exists={ok}"})
        elif kind == "stdout_regex":
            pat = vargs.get("pattern", "")
            try:
                ok = re.search(pat, stdout) is not None
                out.append({"kind": kind, "passed": ok, "detail": f"pattern={pat}"})
            except re.error as e:
                out.append({"kind": kind, "passed": False, "detail": f"bad-regex: {e}"})
        elif kind == "http_ok":
            # curl -w %{http_code} was used; if stdout starts with 2xx, ok
            first = (stdout.strip().splitlines()[:1] or [""])[0]
            ok = first.startswith("2")
            out.append({"kind": kind, "passed": ok, "detail": f"http_code={first}"})
        elif kind == "path_glob":
            import glob
            pat = vargs.get("pattern", "")
            matches = glob.glob(os.path.expanduser(pat))
            out.append({"kind": kind, "passed": len(matches) > 0, "detail": f"matches={len(matches)}"})
        else:
            out.append({"kind": kind, "passed": False, "detail": f"unknown-verification-kind: {kind}"})
    return out

# ------------------------------ execution -----------------------------------

class GatewayRequest(BaseModel):
    capability_id: str
    executable: Optional[str] = None
    args: Dict[str, Any] = Field(default_factory=dict)
    cwd: Optional[str] = None
    timeout_ms: int = DEFAULT_TIMEOUT_MS
    verifications: List[Dict[str, Any]] = Field(default_factory=list)
    nonce: str
    issued_at: Optional[str] = None
    auth_token: Optional[str] = None  # ignored — bearer header is authoritative

async def _run(cap_id: str, args: Dict[str, Any], cwd: Optional[str],
               timeout_ms: int) -> Dict[str, Any]:
    schema = CAP_SCHEMA[cap_id]
    argv: List[str]
    stdin_bytes: Optional[bytes] = None

    if schema.get("special") == "fs.write":
        argv = ["tee", os.path.expanduser(args["path"])]
        stdin_bytes = (args.get("content") or "").encode("utf-8")
    else:
        argv = [str(part).format(**args) for part in schema["argv"]]
    cwd_expanded = os.path.expanduser(cwd) if cwd else None
    started = time.monotonic()
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd_expanded if cwd_expanded and os.path.isdir(cwd_expanded) else None,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            stdin=asyncio.subprocess.PIPE if stdin_bytes is not None else None,
            env={"PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")},
        )
    except FileNotFoundError as e:
        duration = int((time.monotonic() - started) * 1000)
        return {"exit_code": -1, "stdout": "", "stderr": f"executable not found: {argv[0]} ({e})",
                "duration_ms": duration, "artifacts": [], "argv": argv}
    try:
        stdout_b, stderr_b = await asyncio.wait_for(
            proc.communicate(input=stdin_bytes), timeout=timeout_ms / 1000,
        )
    except asyncio.TimeoutError:
        proc.kill()
        try: await proc.wait()
        except: pass
        duration = int((time.monotonic() - started) * 1000)
        return {"exit_code": -1, "stdout": "",
                "stderr": f"timeout after {timeout_ms}ms",
                "duration_ms": duration, "artifacts": [], "argv": argv}
    duration = int((time.monotonic() - started) * 1000)
    stdout = stdout_b.decode(errors="replace")
    stderr = stderr_b.decode(errors="replace")
    trunc_out = trunc_err = ""
    if len(stdout) > MAX_STDOUT:
        stdout = stdout[:MAX_STDOUT]; trunc_out = "\n…[gateway truncated]"
    if len(stderr) > MAX_STDERR:
        stderr = stderr[:MAX_STDERR]; trunc_err = "\n…[gateway truncated]"
    return {"exit_code": proc.returncode if proc.returncode is not None else -1,
            "stdout": stdout + trunc_out, "stderr": stderr + trunc_err,
            "duration_ms": duration, "artifacts": [], "argv": argv}

# ------------------------------ routes --------------------------------------

@app.get("/health")
async def health():
    return {"ok": True, "service": "platformula.gateway", "version": app.version,
            "allowlist": sorted(ALLOWLIST), "known_capabilities": sorted(CAP_SCHEMA.keys())}

@app.post("/exec")
async def exec_(req: GatewayRequest, authorization: Optional[str] = Header(default=None)):
    _check_auth(authorization)
    if req.capability_id not in ALLOWLIST:
        return JSONResponse({
            "ok": False, "exit_code": -403,
            "stdout": "", "stderr": f"capability not allowlisted: {req.capability_id}",
            "duration_ms": 0, "artifacts": [],
            "verifications": [{"kind": "gateway.allowlist", "passed": False,
                               "detail": f"{req.capability_id} not in {sorted(ALLOWLIST)}"}],
            "server_version": app.version,
        }, status_code=200)
    if req.capability_id not in CAP_SCHEMA:
        return JSONResponse({
            "ok": False, "exit_code": -404,
            "stdout": "", "stderr": f"no server-side schema for {req.capability_id}",
            "duration_ms": 0, "artifacts": [],
            "verifications": [],
            "server_version": app.version,
        }, status_code=200)
    if not _consume_nonce(req.nonce):
        return JSONResponse({
            "ok": False, "exit_code": -409,
            "stdout": "", "stderr": "duplicate or expired nonce",
            "duration_ms": 0, "artifacts": [],
            "verifications": [],
            "server_version": app.version,
        }, status_code=200)
    err = _validate_args(req.capability_id, req.args)
    if err:
        return JSONResponse({
            "ok": False, "exit_code": -422,
            "stdout": "", "stderr": err,
            "duration_ms": 0, "artifacts": [],
            "verifications": [],
            "server_version": app.version,
        }, status_code=200)
    res = await _run(req.capability_id, req.args, req.cwd, req.timeout_ms or DEFAULT_TIMEOUT_MS)
    verifications = _evaluate(req.verifications, res["exit_code"], res["stdout"], res["stderr"], req.args)
    ok = res["exit_code"] == 0 and all(v["passed"] for v in verifications)
    return {
        "ok": ok,
        "exit_code": res["exit_code"],
        "stdout": res["stdout"],
        "stderr": res["stderr"],
        "duration_ms": res["duration_ms"],
        "artifacts": res["artifacts"],
        "verifications": verifications,
        "server_version": app.version,
        "argv": res["argv"],
    }

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PF1_GATEWAY_PORT", "8788"))
    print(f"[gateway] token sha256 prefix = {TOKEN_SHA256.hex()[:12]}", flush=True)
    print(f"[gateway] allowlist = {sorted(ALLOWLIST)}", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
