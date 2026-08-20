#!/usr/bin/env node
/**
 * Relay smoke test — no network, no keys, no provider account.
 *
 * Starts a fake OpenAI-compatible upstream, starts the relay against it, and
 * asserts the real contract the Arena page depends on:
 *   - /api/arena/health shape
 *   - SSE delta frames carry upstream text verbatim
 *   - the done frame forwards upstream `usage` unchanged
 *   - a missing key fails loudly (503) instead of degrading silently
 *   - static serving reaches index.html
 *
 * Run: node smoke.mjs   (from botcast-arena/server)
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const UPSTREAM_PORT = 8912;
const RELAY_PORT = 8913;

const CHUNKS = ['Assumption: ', 'the objective is ', 'taken verbatim.'];
const USAGE = { prompt_tokens: 41, completion_tokens: 12, total_tokens: 53 };

let failures = 0;

function check(name, condition, detail = '') {
  const status = condition ? 'PASS' : 'FAIL';
  if (!condition) failures++;
  console.log(`${status}  ${name}${detail && !condition ? ` — ${detail}` : ''}`);
}

const upstream = createServer((request, response) => {
  if (request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }

  response.writeHead(200, { 'content-type': 'text/event-stream' });

  for (const text of CHUNKS) {
    response.write(`data: ${JSON.stringify({
      model: 'fake-model-1',
      choices: [{ delta: { content: text } }]
    })}\n\n`);
  }

  response.write(`data: ${JSON.stringify({
    model: 'fake-model-1',
    choices: [{ delta: {}, finish_reason: 'stop' }]
  })}\n\n`);

  response.write(`data: ${JSON.stringify({ model: 'fake-model-1', choices: [], usage: USAGE })}\n\n`);
  response.write('data: [DONE]\n\n');
  response.end();
});

async function waitForHealth(url, attempts = 40) {
  for (let index = 0; index < attempts; index++) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('relay did not become healthy');
}

async function collectFrames(response) {
  const frames = [];
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });

    let split;
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);

      for (const line of block.split('\n')) {
        if (line.startsWith('data:')) frames.push(JSON.parse(line.slice(5).trim()));
      }
    }
  }

  return frames;
}

function startRelay(env) {
  const child = spawn(process.execPath, [join(HERE, 'relay.mjs')], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  child.stdout.on('data', () => {});
  return child;
}

const baseEnv = {
  PORT: String(RELAY_PORT),
  HOST: '127.0.0.1',
  UPSTREAM_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/v1`,
  STATIC_DIR: join(HERE, '..')
};

const body = {
  model: 'fake-model-1',
  messages: [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'objective' }
  ],
  stream: true
};

await new Promise(resolve => upstream.listen(UPSTREAM_PORT, '127.0.0.1', resolve));

// --- 1. configured relay -------------------------------------------------
let relay = startRelay({ ...baseEnv, UPSTREAM_API_KEY: 'test-key-not-real' });

try {
  const health = await (await waitForHealth(`http://127.0.0.1:${RELAY_PORT}/api/arena/health`)).json();

  check('health.ok', health.ok === true);
  check('health.service', health.service === 'botcast-arena-relay', health.service);
  check('health.streaming', health.streaming === true);
  check('health.upstreamConfigured', health.upstreamConfigured === true);
  check('health declares fan-out unavailable', health.reports?.modelFanOut === 'UNAVAILABLE');

  const chat = await fetch(`http://127.0.0.1:${RELAY_PORT}/api/arena/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  check('chat responds 200', chat.status === 200, String(chat.status));
  check('chat is event-stream', (chat.headers.get('content-type') || '').includes('text/event-stream'));

  const frames = await collectFrames(chat);
  const deltas = frames.filter(frame => frame.type === 'delta');
  const doneFrame = frames.find(frame => frame.type === 'done');

  check('delta frames streamed', deltas.length === CHUNKS.length, `got ${deltas.length}`);
  check('text forwarded verbatim', deltas.map(frame => frame.text).join('') === CHUNKS.join(''));
  check('done frame present', Boolean(doneFrame));
  check('usage forwarded unchanged', JSON.stringify(doneFrame?.usage) === JSON.stringify(USAGE), JSON.stringify(doneFrame?.usage));
  check('finishReason forwarded', doneFrame?.finishReason === 'stop', String(doneFrame?.finishReason));
  check('upstreamMs measured', Number.isFinite(doneFrame?.upstreamMs));
  check('upstreamMs labelled non-compute', /not provider compute time/.test(doneFrame?.upstreamMsNote || ''));

  const badModel = await fetch(`http://127.0.0.1:${RELAY_PORT}/api/arena/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, model: 'bad model!' })
  });
  check('invalid identifier rejected', badModel.status === 400, String(badModel.status));

  const page = await fetch(`http://127.0.0.1:${RELAY_PORT}/`);
  const html = await page.text();
  check('serves index.html', page.status === 200 && html.includes('BOTCAST ARENA'));
} finally {
  relay.kill();
}

// --- 2. unconfigured relay fails loudly ----------------------------------
relay = startRelay({ ...baseEnv, UPSTREAM_API_KEY: '' });

try {
  await waitForHealth(`http://127.0.0.1:${RELAY_PORT}/api/arena/health`);

  const chat = await fetch(`http://127.0.0.1:${RELAY_PORT}/api/arena/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  const payload = await chat.json();
  check('missing key returns 503', chat.status === 503, String(chat.status));
  check('missing key error code', payload.error === 'ERR_UPSTREAM_KEY_UNCONFIGURED', payload.error);
} finally {
  relay.kill();
  upstream.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
