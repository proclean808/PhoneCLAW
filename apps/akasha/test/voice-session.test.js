'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const handler = require('../api/voice-session');

// Deliberately shaped so it cannot be mistaken for a credential: the repo
// scan at the bottom of this file greps every tracked file for /xai-\w{8,}/,
// and a realistic-looking fixture would (correctly) trip it. The underscores
// break the run of alphanumerics while keeping the xai- prefix.
const REAL_KEY = 'xai-FAKE_FIXTURE_NOT_A_REAL_KEY';
const EPHEMERAL = 'ephemeral-abc123';

/** Minimal stand-ins for the Vercel req/res pair. */
function mockRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.body = payload; return this; }
  };
  return res;
}

function mockReq(overrides = {}) {
  const { headers, socket, ...rest } = overrides;
  return {
    method: 'POST',
    headers: {
      host: 'akasha.example',
      'x-vercel-id': 'sfo1::test',
      'x-forwarded-for': '203.0.113.7',
      ...(headers || {})
    },
    socket: socket || { remoteAddress: '10.0.0.1' },
    ...rest
  };
}

/** Swap global fetch for a canned xAI response; returns captured request. */
function stubFetch(t, { status = 200, body = {}, raw = null, throws = null } = {}) {
  const captured = {};
  const original = global.fetch;
  global.fetch = async (url, init) => {
    captured.url = url;
    captured.init = init;
    if (throws) throw throws;
    const text = raw !== null ? raw : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      text: async () => text
    };
  };
  t.after(() => { global.fetch = original; });
  return captured;
}

function withKey(t) {
  process.env.XAI_API_KEY = REAL_KEY;
  handler._resetRateLimits();
  delete process.env.ALLOWED_ORIGINS;
  t.after(() => { delete process.env.XAI_API_KEY; handler._resetRateLimits(); });
}

// ---------- origin policy (acceptance gate 4) ----------

test('same-origin requests are accepted by default', () => {
  delete process.env.ALLOWED_ORIGINS;
  assert.equal(handler.allowedOrigin({ headers: { origin: 'https://akasha.example', host: 'akasha.example' } }), true);
});

test('cross-origin requests are rejected by default', () => {
  delete process.env.ALLOWED_ORIGINS;
  assert.equal(handler.allowedOrigin({ headers: { origin: 'https://attacker.example', host: 'akasha.example' } }), false);
});

test('configured origins are enforced', () => {
  process.env.ALLOWED_ORIGINS = 'https://studio.example,https://preview.example';
  assert.equal(handler.allowedOrigin({ headers: { origin: 'https://studio.example', host: 'other.example' } }), true);
  assert.equal(handler.allowedOrigin({ headers: { origin: 'https://other.example', host: 'other.example' } }), false);
  delete process.env.ALLOWED_ORIGINS;
});

test('x-forwarded-host is honoured behind the edge', () => {
  delete process.env.ALLOWED_ORIGINS;
  assert.equal(handler.allowedOrigin({
    headers: { origin: 'https://akasha.example', host: 'internal', 'x-forwarded-host': 'akasha.example' }
  }), true);
});

test('a malformed origin header is rejected, not thrown on', () => {
  delete process.env.ALLOWED_ORIGINS;
  assert.equal(handler.allowedOrigin({ headers: { origin: ':::not a url', host: 'akasha.example' } }), false);
});

test('disallowed origin is refused with 403', async (t) => {
  withKey(t);
  const res = mockRes();
  await handler(mockReq({ headers: { origin: 'https://attacker.example' } }), res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: 'origin_not_allowed' });
});

// ---------- method policy (acceptance gate 4) ----------

for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
  test(`${method} is rejected with 405`, async (t) => {
    withKey(t);
    const res = mockRes();
    await handler(mockReq({ method }), res);
    assert.equal(res.statusCode, 405);
  });
}

test('responses are marked no-store', async (t) => {
  withKey(t);
  stubFetch(t, { body: { value: EPHEMERAL } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.headers['cache-control'], 'no-store');
});

// ---------- mint path ----------

test('returns the ephemeral secret', async (t) => {
  withKey(t);
  stubFetch(t, { body: { value: EPHEMERAL, expires_at: 1893456000 } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { value: EPHEMERAL, expires_at: 1893456000 });
});

test('the permanent key is sent upstream and never returned', async (t) => {
  withKey(t);
  const cap = stubFetch(t, { body: { value: EPHEMERAL, api_key: REAL_KEY, echo: REAL_KEY } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(cap.init.headers.Authorization, `Bearer ${REAL_KEY}`);
  assert.equal(cap.url, 'https://api.x.ai/v1/realtime/client_secrets');
  // Even when the upstream echoes the key back, it must not survive outward.
  assert.ok(!JSON.stringify(res.body).includes(REAL_KEY));
  assert.deepEqual(Object.keys(res.body).sort(), ['expires_at', 'value']);
});

test('a missing expires_at is filled in', async (t) => {
  withKey(t);
  stubFetch(t, { body: { value: EPHEMERAL } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(typeof res.body.expires_at, 'number');
  assert.ok(res.body.expires_at > Math.floor(Date.now() / 1000));
});

test('nested and string client_secret shapes are accepted', () => {
  assert.equal(handler.extractSecret({ client_secret: { value: 'a', expires_at: 7 } }).value, 'a');
  assert.equal(handler.extractSecret({ client_secret: { value: 'a', expires_at: 7 } }).expiresAt, 7);
  assert.equal(handler.extractSecret({ client_secret: 'b', expires_at: 9 }).value, 'b');
  assert.equal(handler.extractSecret({ token: 'c' }).value, 'c');
  assert.equal(handler.extractSecret({ secret: 'd' }).value, 'd');
  assert.equal(handler.extractSecret({ nothing: true }).value, undefined);
  assert.equal(handler.extractSecret(null).value, undefined);
});

// ---------- TTL policy ----------

test('TTL is clamped to the allowed window', () => {
  const { MIN_TTL_SECONDS, MAX_TTL_SECONDS, DEFAULT_TTL_SECONDS } = handler.LIMITS;
  assert.equal(handler.clampTtl(300), 300);
  assert.equal(handler.clampTtl(5), MIN_TTL_SECONDS);
  assert.equal(handler.clampTtl(86400), MAX_TTL_SECONDS);
  assert.equal(handler.clampTtl(-1), MIN_TTL_SECONDS);
  assert.equal(handler.clampTtl('nonsense'), DEFAULT_TTL_SECONDS);
  assert.equal(handler.clampTtl(undefined), DEFAULT_TTL_SECONDS);
});

test('TTL is read from the request body, parsed or raw', () => {
  const { DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS } = handler.LIMITS;
  assert.equal(handler.readTtl({ expires_after: { seconds: 120 } }), 120);
  assert.equal(handler.readTtl('{"expires_after":{"seconds":120}}'), 120);
  assert.equal(handler.readTtl('not json'), DEFAULT_TTL_SECONDS);
  assert.equal(handler.readTtl(undefined), DEFAULT_TTL_SECONDS);
  assert.equal(handler.readTtl({ expires_after: { seconds: 99999 } }), MAX_TTL_SECONDS);
});

test('the clamped TTL is what goes upstream', async (t) => {
  withKey(t);
  const cap = stubFetch(t, { body: { value: EPHEMERAL } });
  const res = mockRes();
  await handler(mockReq({ body: { expires_after: { seconds: 99999 } } }), res);
  assert.equal(JSON.parse(cap.init.body).expires_after.seconds, handler.LIMITS.MAX_TTL_SECONDS);
});

// ---------- failure modes: honest, never a fabricated token ----------

test('an unconfigured server reports 503', async (t) => {
  delete process.env.XAI_API_KEY;
  handler._resetRateLimits();
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: 'voice_unavailable' });
});

test('upstream key rejection becomes 502, not 401', async (t) => {
  withKey(t);
  stubFetch(t, { status: 401, body: { error: `key ${REAL_KEY} is bad` } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'voice_upstream_rejected_key' });
});

test('upstream error text is never echoed to the caller', async (t) => {
  withKey(t);
  stubFetch(t, { status: 400, body: { error: `key ${REAL_KEY} is malformed` } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.ok(!JSON.stringify(res.body).includes(REAL_KEY));
});

test('upstream 429 surfaces as 429', async (t) => {
  withKey(t);
  stubFetch(t, { status: 429, body: { error: 'slow down' } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 429);
});

test('upstream 5xx becomes 502', async (t) => {
  withKey(t);
  stubFetch(t, { status: 500, body: { error: 'boom' } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
});

test('a network failure or timeout becomes 502', async (t) => {
  withKey(t);
  stubFetch(t, { throws: new Error('ETIMEDOUT') });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'voice_upstream_unavailable' });
});

test('a non-JSON upstream body becomes 502', async (t) => {
  withKey(t);
  stubFetch(t, { raw: '<html>gateway</html>' });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'voice_upstream_malformed' });
});

test('a tokenless upstream body becomes 502, never a fabricated token', async (t) => {
  withKey(t);
  stubFetch(t, { body: { ok: true } });
  const res = mockRes();
  await handler(mockReq(), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'voice_upstream_no_secret' });
});

// ---------- rate limiting ----------

test('a burst from one caller is capped', async (t) => {
  withKey(t);
  stubFetch(t, { body: { value: EPHEMERAL } });
  const codes = [];
  for (let i = 0; i < handler.LIMITS.RATE_LIMIT_MINTS + 2; i++) {
    const res = mockRes();
    await handler(mockReq(), res);
    codes.push(res.statusCode);
  }
  assert.deepEqual(codes.slice(0, handler.LIMITS.RATE_LIMIT_MINTS),
    new Array(handler.LIMITS.RATE_LIMIT_MINTS).fill(200));
  assert.deepEqual(codes.slice(handler.LIMITS.RATE_LIMIT_MINTS), [429, 429]);
});

test('the limit is per caller', async (t) => {
  withKey(t);
  stubFetch(t, { body: { value: EPHEMERAL } });
  for (let i = 0; i < handler.LIMITS.RATE_LIMIT_MINTS; i++) {
    await handler(mockReq(), mockRes());
  }
  const blocked = mockRes();
  await handler(mockReq(), blocked);
  const other = mockRes();
  await handler(mockReq({ headers: { 'x-forwarded-for': '198.51.100.4' } }), other);
  assert.equal(blocked.statusCode, 429);
  assert.equal(other.statusCode, 200);
});

test('the window slides', () => {
  handler._resetRateLimits();
  const t0 = 1_000_000;
  for (let i = 0; i < handler.LIMITS.RATE_LIMIT_MINTS; i++) {
    assert.equal(handler.rateLimited('ip', t0 + i), false);
  }
  assert.equal(handler.rateLimited('ip', t0 + 100), true);
  assert.equal(handler.rateLimited('ip', t0 + handler.LIMITS.RATE_LIMIT_WINDOW_MS + 1), false);
  handler._resetRateLimits();
});

test('rate-limit key ignores a client-spoofed first X-Forwarded-For hop', () => {
  const edge = {
    headers: {
      'x-vercel-id': 'sfo1::test',
      'x-forwarded-for': '198.51.100.1, 203.0.113.9'
    },
    socket: { remoteAddress: '10.0.0.1' }
  };
  const spoofed = {
    headers: {
      'x-vercel-id': 'sfo1::test',
      'x-forwarded-for': '192.0.2.55, 203.0.113.9'
    },
    socket: { remoteAddress: '10.0.0.1' }
  };
  assert.equal(handler.clientKey(edge), '203.0.113.9');
  assert.equal(handler.clientKey(spoofed), '203.0.113.9');
});

test('direct hits do not honour X-Forwarded-For', () => {
  const req = {
    headers: { 'x-forwarded-for': '198.51.100.1' },
    socket: { remoteAddress: '10.0.0.1' }
  };
  assert.equal(handler.clientKey(req), '10.0.0.1');
});

test('timer labels are assigned with textContent, not innerHTML interpolation', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('${lab.label'), false);
  assert.match(html, /hint\.textContent\s*=\s*lab\.label/);
  assert.match(html, /if\(V\.manual\|\|V\.connGen!==gen\)return/);
});

// ---------- the shipped page (acceptance gates 3 and 5) ----------

const PAGE = path.join(__dirname, '..', 'public', 'index.html');

test('the studio page ships and is the Grok build, not the Poe baseline', () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  assert.ok(html.length > 40_000, `page is only ${html.length} bytes`);
  assert.ok(!html.includes('Poe runtime'), 'page still references the Poe runtime');
  assert.ok(html.includes('grok-voice-latest'));
});

test('the page calls only the same-origin broker', () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  assert.ok(html.includes("SESSION_ENDPOINT='/api/voice-session'"));
  // The only api.x.ai reference may be the WebSocket, which carries the
  // ephemeral secret — never a fetch of the client_secrets endpoint.
  assert.ok(!html.includes('client_secrets'), 'page must not mint its own secret');
});

test('no permanent credential appears in tracked source', () => {
  const root = path.join(__dirname, '..');
  const suspect = /xai-[a-zA-Z0-9]{8,}/;
  const skip = new Set(['node_modules', '.vercel', '.git']);
  const offenders = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (/\.(png|jpg|jpeg|gif|woff2?|ttf|ico)$/i.test(entry.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      // `xai-client-secret.` is the WebSocket subprotocol prefix, not a key.
      if (suspect.test(text.replace(/xai-client-secret/g, ''))) offenders.push(full);
    }
  })(root);
  assert.deepEqual(offenders, [], `possible credential in: ${offenders.join(', ')}`);
});

test('.env.example carries no value', () => {
  const env = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  assert.match(env, /^XAI_API_KEY=\s*$/m);
});
