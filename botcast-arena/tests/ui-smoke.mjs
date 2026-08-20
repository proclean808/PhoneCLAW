#!/usr/bin/env node
/**
 * Arena page smoke test (headless Chromium via Playwright).
 *
 * Verifies the two paths a fresh deployment must get right before anyone
 * trusts a receipt:
 *   1. offline transport — a run completes, streams, labels itself SIMULATED,
 *      produces branch receipts, and passes the control audit;
 *   2. an unconfigured relay — the run fails loudly with the upstream status
 *      in the receipt instead of degrading into invented output.
 *
 * Requires playwright (globally installed in this environment):
 *   NODE_PATH=$(npm root -g) node tests/ui-smoke.mjs
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 8914;             // relay with no key: honest-failure path
const LIVE_PORT = 8916;        // relay wired to the fake upstream below
const UPSTREAM_PORT = 8915;    // fake OpenAI-compatible upstream
const ORIGIN = `http://127.0.0.1:${PORT}`;
const LIVE_ORIGIN = `http://127.0.0.1:${LIVE_PORT}`;

const UPSTREAM_TEXT = 'Assumption: the objective is answered verbatim.';
const UPSTREAM_USAGE = { prompt_tokens: 41, completion_tokens: 12, total_tokens: 53 };

let failures = 0;

function check(name, condition, detail = '') {
  if (!condition) failures++;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail && !condition ? ` — ${detail}` : ''}`);
}

const relay = spawn(process.execPath, [join(ROOT, 'server', 'relay.mjs')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', STATIC_DIR: ROOT, UPSTREAM_API_KEY: '' },
  stdio: ['ignore', 'pipe', 'inherit']
});
relay.stdout.on('data', () => {});

const upstream = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(`data: ${JSON.stringify({ model: 'fake-model-1', choices: [{ delta: { content: UPSTREAM_TEXT } }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ model: 'fake-model-1', choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ model: 'fake-model-1', choices: [], usage: UPSTREAM_USAGE })}\n\n`);
  response.write('data: [DONE]\n\n');
  response.end();
});

const liveRelay = spawn(process.execPath, [join(ROOT, 'server', 'relay.mjs')], {
  env: {
    ...process.env,
    PORT: String(LIVE_PORT),
    HOST: '127.0.0.1',
    STATIC_DIR: ROOT,
    UPSTREAM_API_KEY: 'test-key-not-real',
    UPSTREAM_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/v1`
  },
  stdio: ['ignore', 'pipe', 'inherit']
});
liveRelay.stdout.on('data', () => {});

async function waitForServer(origin = ORIGIN) {
  for (let index = 0; index < 50; index++) {
    try {
      if ((await fetch(`${origin}/api/arena/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('static server did not start');
}

async function runArena(page, url, objective) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('.model').length > 0);
  await page.fill('#objective', objective);
  await page.click('#launch');
  await page.waitForFunction(() => !document.querySelector('#launch').disabled, { timeout: 60000 });
}

await new Promise(resolve => upstream.listen(UPSTREAM_PORT, '127.0.0.1', resolve));
await waitForServer();
await waitForServer(LIVE_ORIGIN);

const CHROME_CANDIDATES = [
  process.env.CHROMIUM_PATH,
  '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
  '/opt/pw-browsers/chromium/chrome-linux/chrome'
].filter(Boolean);

const executablePath = CHROME_CANDIDATES.find(candidate => existsSync(candidate));

const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(String(error)));

try {
  // --- 1. offline transport -------------------------------------------------
  await runArena(page, `${ORIGIN}/?transport=offline`, 'Smoke: summarise the evidence contract.');

  check('offline transport selected', (await page.textContent('#transportBadge')).trim() === 'OFFLINE');

  const statuses = await page.$$eval('#traceTable tbody tr td:nth-child(4)', cells =>
    cells.map(cell => cell.textContent.trim()));
  check('all offline branches complete', statuses.length > 0 && statuses.every(status => status === 'COMPLETE'),
    statuses.join(','));

  const bodies = await page.$$eval('.result .raw', nodes => nodes.map(node => node.textContent));
  check('offline output labelled SIMULATED', bodies.every(text => text.includes('SIMULATED')));

  const unavailable = await page.$$eval('#traceTable tbody tr', rows =>
    rows.map(row => row.children[10].textContent.trim()));
  check('token columns stay UNAVAILABLE offline', unavailable.every(cell => cell === 'UNAVAILABLE'),
    unavailable.join(','));

  const ttfb = await page.$$eval('#traceTable tbody tr', rows =>
    rows.map(row => Number(row.children[7].textContent.trim())));
  check('client TTFB observed', ttfb.every(value => Number.isFinite(value) && value >= 0), ttfb.join(','));

  await page.click('nav button[data-panel=controls]');
  await page.click('#runAudit');
  await page.waitForSelector('.control');

  const audit = await page.$$eval('.control', nodes => nodes.map(node => ({
    name: node.querySelector('div').childNodes[0].textContent.trim(),
    verdict: node.querySelector('.badge').textContent.trim()
  })));
  const failed = audit.filter(entry => entry.verdict !== 'PASS');
  check('control audit passes offline', failed.length === 0, failed.map(entry => entry.name).join(', '));

  const receipt = await page.evaluate(() => {
    const item = document.querySelector('.memory-item div');
    return item ? item.textContent.replace(/\s+/g, ' ').trim() : '';
  });
  check('session receipt recorded', receipt.includes('offline') && receipt.includes('SIMULATED'), receipt);

  // --- 2. unconfigured relay fails loudly ----------------------------------
  await runArena(page, `${ORIGIN}/?transport=relay`, 'Smoke: relay without a key must fail loudly.');

  const errors = await page.$$eval('#traceTable tbody tr', rows =>
    rows.map(row => row.children[13].textContent.trim()));
  check('relay branches error with upstream status', errors.length > 0 && errors.every(code => code.includes('503')),
    errors.join(' | '));

  const relayBodies = await page.$$eval('.result .raw', nodes => nodes.map(node => node.textContent));
  check('no fabricated content on failure',
    relayBodies.every(text => text.includes('ERR_') || text.trim() === '' || text.includes('Awaiting run')),
    relayBodies.join(' | ').slice(0, 200));

  // --- 3. configured relay carries provider-reported evidence --------------
  await runArena(page, `${LIVE_ORIGIN}/?transport=relay`, 'Smoke: relay with a working upstream.');

  const liveStatuses = await page.$$eval('#traceTable tbody tr td:nth-child(4)', cells =>
    cells.map(cell => cell.textContent.trim()));
  check('live relay branches complete', liveStatuses.length > 0 && liveStatuses.every(status => status === 'COMPLETE'),
    liveStatuses.join(','));

  const liveBodies = await page.$$eval('.result .raw', nodes => nodes.map(node => node.textContent.trim()));
  check('upstream text rendered verbatim', liveBodies.every(text => text === UPSTREAM_TEXT), liveBodies.join(' | '));
  check('live output not labelled simulated', liveBodies.every(text => !text.includes('SIMULATED')));

  const tokens = await page.$$eval('#traceTable tbody tr', rows =>
    rows.map(row => [row.children[10].textContent.trim(), row.children[11].textContent.trim()]));
  check('provider token counts surfaced',
    tokens.every(([input, output]) => input === '41' && output === '12'),
    JSON.stringify(tokens));

  const upstreamMs = await page.$$eval('#traceTable tbody tr', rows =>
    rows.map(row => row.children[9].textContent.trim()));
  check('relay upstream wall time surfaced', upstreamMs.every(value => /^\d+$/.test(value)), upstreamMs.join(','));

  const receiptJson = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#traceTable tbody tr')];
    return rows.length;
  });
  check('trace rows rendered', receiptJson > 0);

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
} finally {
  await browser.close();
  relay.kill();
  liveRelay.kill();
  upstream.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
