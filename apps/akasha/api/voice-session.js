'use strict';

/**
 * Voice session broker.
 *
 * The studio opens a WebSocket straight to xAI's realtime endpoint from the
 * browser. That handshake needs a credential, and a browser is not a place to
 * keep one: anything shipped to the page is readable by anyone who loads it.
 *
 * So XAI_API_KEY stays here, server-side, and this endpoint exchanges it for a
 * short-lived ephemeral client secret scoped to a single realtime session.
 * Only that secret crosses to the browser.
 *
 *   POST https://api.x.ai/v1/realtime/client_secrets
 *   Authorization: Bearer <XAI_API_KEY>
 *   {"expires_after": {"seconds": 300}}
 * -> {"value": "<secret>", "expires_at": <unix seconds>}
 *
 * The client then opens wss://api.x.ai/v1/realtime?model=grok-voice-latest
 * with the subprotocol `xai-client-secret.<value>`.
 */

const XAI_ENDPOINT = process.env.XAI_CLIENT_SECRETS_URL
  || 'https://api.x.ai/v1/realtime/client_secrets';

// A secret only needs to survive one WS handshake. Short TTLs keep the blast
// radius of a leaked one small, so a caller may ask for less but never more.
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 600;
const DEFAULT_TTL_SECONDS = 300;

const UPSTREAM_TIMEOUT_MS = Number(process.env.XAI_BROKER_TIMEOUT_MS || 10_000);

// Each mint bills the shared API key, so an open endpoint is an open tab on
// someone else's account.
//
// NOTE: this counter lives in instance memory. On Vercel that means it is
// per-warm-instance, not global — it blunts a single-client burst but is not a
// distributed limit. BUILD_SPEC item 4 tracks moving this to shared storage
// alongside signed-nonce session binding before public launch. It is a speed
// bump, and is documented as one rather than being presented as real quota.
const RATE_LIMIT_MINTS = Number(process.env.XAI_BROKER_RATE_LIMIT || 12);
const RATE_LIMIT_WINDOW_MS = Number(process.env.XAI_BROKER_RATE_WINDOW_MS || 60_000);

const mints = new Map();

function allowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  if (configured.length) return configured.includes(origin);
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

function clientKey(req) {
  // Rate-limit buckets are not authentication. Still, do not let a caller
  // pick the bucket by forging X-Forwarded-For. Honour forwarding headers
  // only when the request arrived through Vercel's edge (which sets
  // x-vercel-id). Direct hits on the Node listener use the socket peer.
  const headers = req.headers || {};
  const viaVercel = Boolean(headers['x-vercel-id'] || process.env.VERCEL);
  if (viaVercel) {
    const platform = headers['x-real-ip'] || headers['x-vercel-forwarded-for'];
    if (platform) {
      const ip = String(platform).split(',')[0].trim();
      if (ip) return ip;
    }
    const fwd = headers['x-forwarded-for'];
    if (fwd) {
      const hops = String(fwd).split(',').map((hop) => hop.trim()).filter(Boolean);
      // Last hop is the address the immediate proxy observed; earlier hops
      // are client-supplied and can be rotated to bypass the limiter.
      if (hops.length) return hops[hops.length - 1];
    }
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimited(key, now = Date.now()) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const hits = (mints.get(key) || []).filter(t => t > cutoff);
  if (hits.length >= RATE_LIMIT_MINTS) {
    mints.set(key, hits);
    return true;
  }
  hits.push(now);
  mints.set(key, hits);
  if (mints.size > 4096) {
    for (const [k, v] of mints) if (!v.length || v[v.length - 1] <= cutoff) mints.delete(k);
  }
  return false;
}

function clampTtl(seconds) {
  const requested = Number.parseInt(seconds, 10);
  if (!Number.isFinite(requested)) return DEFAULT_TTL_SECONDS;
  return Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, requested));
}

/**
 * Pull {value, expiresAt} out of an xAI client-secret response.
 * The documented shape is flat {value, expires_at}; the nested
 * {client_secret:{...}} form is accepted too, because sibling realtime APIs
 * use it and an extra branch is cheaper than a broken Connect button.
 */
function extractSecret(payload) {
  if (!payload || typeof payload !== 'object') return {};
  const nested = payload.client_secret;
  if (nested && typeof nested === 'object' && typeof nested.value === 'string' && nested.value) {
    const exp = typeof nested.expires_at === 'number' ? nested.expires_at : payload.expires_at;
    return { value: nested.value, expiresAt: typeof exp === 'number' ? exp : undefined };
  }
  if (typeof nested === 'string' && nested) {
    return {
      value: nested,
      expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at : undefined
    };
  }
  for (const key of ['value', 'token', 'secret']) {
    if (typeof payload[key] === 'string' && payload[key]) {
      return {
        value: payload[key],
        expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at : undefined
      };
    }
  }
  return {};
}

function readTtl(body) {
  if (!body) return DEFAULT_TTL_SECONDS;
  let parsed = body;
  if (typeof body === 'string') {
    try { parsed = JSON.parse(body); } catch { return DEFAULT_TTL_SECONDS; }
  }
  return clampTtl(parsed && parsed.expires_after && parsed.expires_after.seconds);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (!allowedOrigin(req)) return res.status(403).json({ error: 'origin_not_allowed' });
  if (!process.env.XAI_API_KEY) return res.status(503).json({ error: 'voice_unavailable' });
  if (rateLimited(clientKey(req))) return res.status(429).json({ error: 'rate_limited' });

  const ttl = readTtl(req.body);

  let upstream;
  let text;
  try {
    upstream = await fetch(XAI_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.XAI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ expires_after: { seconds: ttl } }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
    text = await upstream.text();
  } catch {
    return res.status(502).json({ error: 'voice_upstream_unavailable' });
  }

  if (!upstream.ok) {
    // Upstream error text can quote request details back, so it is logged
    // server-side and summarized to the caller by class alone.
    console.warn('voice-session upstream %s: %s', upstream.status, String(text).slice(0, 500));
    if (upstream.status === 429) return res.status(429).json({ error: 'rate_limited' });
    if (upstream.status === 401 || upstream.status === 403) {
      // A bad *server* key is not the browser's fault; echoing 401 would tell
      // the user their own request was refused.
      return res.status(502).json({ error: 'voice_upstream_rejected_key' });
    }
    return res.status(502).json({ error: 'voice_upstream_error' });
  }

  let payload;
  try { payload = JSON.parse(text); } catch {
    return res.status(502).json({ error: 'voice_upstream_malformed' });
  }

  // Deliberately not a passthrough: whatever xAI adds to that body later
  // should not reach the page without someone deciding it should.
  const { value, expiresAt } = extractSecret(payload);
  if (!value) {
    console.warn('voice-session upstream returned no client secret');
    return res.status(502).json({ error: 'voice_upstream_no_secret' });
  }

  return res.status(200).json({
    value,
    expires_at: expiresAt ?? Math.floor(Date.now() / 1000) + ttl
  });
};

module.exports.allowedOrigin = allowedOrigin;
module.exports.clampTtl = clampTtl;
module.exports.readTtl = readTtl;
module.exports.extractSecret = extractSecret;
module.exports.rateLimited = rateLimited;
module.exports.clientKey = clientKey;
module.exports._resetRateLimits = () => mints.clear();
module.exports.LIMITS = {
  MIN_TTL_SECONDS, MAX_TTL_SECONDS, DEFAULT_TTL_SECONDS,
  RATE_LIMIT_MINTS, RATE_LIMIT_WINDOW_MS
};
