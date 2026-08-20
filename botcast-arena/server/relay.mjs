#!/usr/bin/env node
/**
 * BotCast Arena relay — zero-dependency Node service.
 *
 * Purpose: keep the provider API key server-side and give the Arena page a
 * single, host-independent contract:
 *
 *   GET  /api/arena/health -> { ok, service, version, streaming, models, ... }
 *   POST /api/arena/chat   -> text/event-stream of arena frames:
 *        data: {"type":"delta","text":"..."}
 *        data: {"type":"done","usage":{...}|null,"model":"...",
 *               "finishReason":"stop","upstreamMs":1234}
 *        data: {"type":"error","code":"ERR_...","message":"..."}
 *
 * Evidence rules this relay obeys:
 *  - `usage` is forwarded verbatim from the upstream response, or null. It is
 *    never estimated, and token counts are never derived from character counts.
 *  - `upstreamMs` is this process's own measured wall time around the upstream
 *    request. It is explicitly not provider compute time, and the UI labels it
 *    that way.
 *  - Nothing about internal tool calls or model-side fan-out is reported,
 *    because no upstream we speak to exposes it.
 *
 * Runs on Node 18+ (global fetch). No build step, no dependencies.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const UPSTREAM_BASE_URL = (process.env.UPSTREAM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const UPSTREAM_API_KEY = process.env.UPSTREAM_API_KEY || '';
const ALLOWED_MODELS = (process.env.ALLOWED_MODELS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const STATIC_DIR = resolve(process.env.STATIC_DIR || join(HERE, '..'));
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 180000);
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES || 1_000_000);

const VERSION = '1.0.0';
const SERVICE = 'botcast-arena-relay';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const corsHeaders = () => ({
  'access-control-allow-origin': CORS_ORIGIN,
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-max-age': '600'
});

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...corsHeaders()
  });
  response.end(body);
}

function log(event, detail = {}) {
  // Keys are never part of `detail`; only ids, models, statuses and timings.
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('ERR_BODY_TOO_LARGE');
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('ERR_BODY_NOT_JSON');
  }
}

function validateChatBody(body) {
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const messages = Array.isArray(body.messages) ? body.messages : null;

  if (!model) return { error: 'ERR_MODEL_REQUIRED' };
  if (!/^[A-Za-z0-9._:\/-]{2,120}$/.test(model)) return { error: 'ERR_MODEL_IDENTIFIER_INVALID' };
  if (!messages || !messages.length) return { error: 'ERR_MESSAGES_REQUIRED' };

  for (const message of messages) {
    if (!message || typeof message.content !== 'string') return { error: 'ERR_MESSAGE_CONTENT_INVALID' };
    if (!['system', 'user', 'assistant'].includes(message.role)) return { error: 'ERR_MESSAGE_ROLE_INVALID' };
  }

  if (ALLOWED_MODELS.length && !ALLOWED_MODELS.includes(model)) {
    return { error: `ERR_MODEL_NOT_ALLOWED: ${model}` };
  }

  return { model, messages };
}

function sseWrite(response, frame) {
  response.write(`data: ${JSON.stringify(frame)}\n\n`);
}

async function handleChat(request, response) {
  let body;

  try {
    body = await readBody(request);
  } catch (error) {
    return sendJson(response, 400, { error: error.message });
  }

  const parsed = validateChatBody(body);
  if (parsed.error) return sendJson(response, 400, { error: parsed.error });

  if (!UPSTREAM_API_KEY) {
    return sendJson(response, 503, {
      error: 'ERR_UPSTREAM_KEY_UNCONFIGURED',
      detail: 'Set UPSTREAM_API_KEY on the relay. The relay never accepts a key from the browser.'
    });
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), UPSTREAM_TIMEOUT_MS);
  request.on('close', () => abort.abort());

  const startedAt = Date.now();
  let upstream;

  try {
    upstream = await fetch(`${UPSTREAM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${UPSTREAM_API_KEY}`
      },
      body: JSON.stringify({
        model: parsed.model,
        messages: parsed.messages,
        stream: true,
        stream_options: { include_usage: true }
      }),
      signal: abort.signal
    });
  } catch (error) {
    clearTimeout(timer);
    log('upstream_unreachable', { model: parsed.model, name: error?.name });
    return sendJson(response, 502, {
      error: error?.name === 'AbortError' ? 'ERR_UPSTREAM_TIMEOUT' : 'ERR_UPSTREAM_UNREACHABLE'
    });
  }

  if (!upstream.ok) {
    clearTimeout(timer);
    const detail = (await upstream.text().catch(() => '')).slice(0, 500);
    log('upstream_http_error', { model: parsed.model, status: upstream.status });
    return sendJson(response, 502, {
      error: `ERR_UPSTREAM_HTTP_${upstream.status}`,
      detail
    });
  }

  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...corsHeaders()
  });

  const decoder = new TextDecoder();
  const done = { usage: null, model: null, finishReason: null };
  let buffer = '';
  let chars = 0;

  try {
    for await (const chunk of upstream.body) {
      buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');

      let split;
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);

        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;

          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          let frame;
          try {
            frame = JSON.parse(payload);
          } catch {
            continue; // a keepalive or non-JSON frame is not evidence
          }

          if (frame.error) {
            sseWrite(response, {
              type: 'error',
              code: 'ERR_UPSTREAM_STREAM',
              message: String(frame.error.message || frame.error).slice(0, 500)
            });
            continue;
          }

          if (frame.model) done.model = frame.model;
          if (frame.usage) done.usage = frame.usage;

          const choice = frame.choices?.[0];
          if (choice?.finish_reason) done.finishReason = choice.finish_reason;

          const text = choice?.delta?.content ?? choice?.message?.content;
          if (typeof text === 'string' && text) {
            chars += text.length;
            sseWrite(response, { type: 'delta', text });
          }
        }
      }
    }

    sseWrite(response, {
      type: 'done',
      usage: done.usage,
      model: done.model,
      finishReason: done.finishReason,
      upstreamMs: Date.now() - startedAt,
      upstreamMsNote: 'relay-measured wall time; not provider compute time'
    });

    log('chat_complete', {
      model: parsed.model,
      chars,
      upstreamMs: Date.now() - startedAt,
      usageReported: Boolean(done.usage)
    });
  } catch (error) {
    sseWrite(response, {
      type: 'error',
      code: error?.name === 'AbortError' ? 'ERR_UPSTREAM_TIMEOUT' : 'ERR_UPSTREAM_STREAM',
      message: String(error?.message || error).slice(0, 300)
    });
    log('chat_stream_error', { model: parsed.model, name: error?.name });
  } finally {
    clearTimeout(timer);
    response.end();
  }
}

async function serveStatic(request, response, pathname) {
  const relative = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const target = join(STATIC_DIR, relative);

  if (!target.startsWith(STATIC_DIR)) return sendJson(response, 403, { error: 'ERR_FORBIDDEN_PATH' });

  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error('not a file');

    const file = await readFile(target);
    response.writeHead(200, {
      'content-type': MIME[extname(target)] || 'application/octet-stream',
      'content-length': file.length,
      'cache-control': 'no-store',
      ...corsHeaders()
    });
    response.end(file);
  } catch {
    sendJson(response, 404, { error: 'ERR_NOT_FOUND', path: relative });
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);

  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders());
    return response.end();
  }

  if (url.pathname === '/api/arena/health') {
    return sendJson(response, 200, {
      ok: true,
      service: SERVICE,
      version: VERSION,
      streaming: true,
      upstreamConfigured: Boolean(UPSTREAM_API_KEY),
      upstreamBaseUrl: UPSTREAM_BASE_URL,
      models: ALLOWED_MODELS,
      reports: {
        usage: 'forwarded verbatim from upstream when present, else null',
        upstreamMs: 'relay-measured wall time, not provider compute time',
        internalToolCalls: 'UNAVAILABLE',
        modelFanOut: 'UNAVAILABLE'
      },
      at: new Date().toISOString()
    });
  }

  if (url.pathname === '/api/arena/chat') {
    if (request.method !== 'POST') return sendJson(response, 405, { error: 'ERR_METHOD_NOT_ALLOWED' });
    return handleChat(request, response);
  }

  if (request.method === 'GET') return serveStatic(request, response, url.pathname);

  sendJson(response, 404, { error: 'ERR_NOT_FOUND' });
});

server.listen(PORT, HOST, () => {
  log('relay_listening', {
    service: SERVICE,
    version: VERSION,
    port: PORT,
    staticDir: STATIC_DIR,
    upstreamBaseUrl: UPSTREAM_BASE_URL,
    upstreamConfigured: Boolean(UPSTREAM_API_KEY),
    allowedModels: ALLOWED_MODELS.length || 'unrestricted'
  });
});
