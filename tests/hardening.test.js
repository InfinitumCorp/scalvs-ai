// Input-hardening and failure-mode fixes from the 2026-12-10 review:
// malformed bodies get 400 (not 500), the connector URL guard and MCP redirects
// can't reach private hosts, the cron never double-runs an automation that
// "Run now" is working on, and a streamed Google answer is not cut off by the
// time-to-first-byte timer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncHandler } from '../api/sync.js';
import { tokenSubject } from '../src/sync.js';
import { buildSystemPrompt, POST as runPOST, streamCompletion } from '../api/run.js';
import { checkUrl } from '../api/_vault.js';
import { listTools } from '../api/_mcp.js';
import * as auto from '../api/automations.js';
import { googleChat, resetGoogleAiState } from '../api/_google-ai.js';

const ORIGIN = 'https://scalvs.test';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'ES256' })}.${b64({ sub: 'cid_h' })}.sig`;
const kvEnv = () => {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
};

test('/api/sync answers 400 to JSON that is not an object', async () => {
  const handle = createSyncHandler({ verify: async (t) => tokenSubject(t) });
  for (const body of ['5', '"x"', 'true', '[]', 'null']) {
    const res = await handle(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body }), kvEnv());
    assert.equal(res.status, 400, body);
  }
});

test('buildSystemPrompt tolerates a null agent and caps context and tools', () => {
  assert.match(buildSystemPrompt(null), /You are "Agent"/);
  const huge = buildSystemPrompt({ name: 'A', tools: Array.from({ length: 5000 }, (_, i) => `tool${i}`) }, Array.from({ length: 5000 }, () => 'x'.repeat(400)));
  assert.ok(huge.length < 60000, `system prompt is ${huge.length} chars`);
});

test('/api/run does not crash on agent: null or a non-object body', async () => {
  const env = { AI: { run: async () => ({ response: 'ok' }) } }; // live via the Workers AI binding, no network
  const post = (body) => runPOST(new Request(`${ORIGIN}/api/run`, { method: 'POST', body }), env);
  const res = await post(JSON.stringify({ task: 'hi', agent: null }));
  assert.equal(res.status, 200);
  assert.equal((await post('5')).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post(JSON.stringify({ task: 'hi', agent: 'Atlas' }))).status, 200);
});

test('connector URL guard: a trailing dot does not hide localhost', () => {
  delete process.env.SCALVS_ALLOW_LOCAL;
  for (const bad of ['https://localhost./mcp', 'https://localhost../mcp', 'https://foo.localhost./mcp', 'https://box.internal./mcp']) {
    assert.throws(() => checkUrl(bad, {}), undefined, bad);
  }
  assert.equal(checkUrl('https://mcp.example.com./mcp', {}).hostname, 'mcp.example.com.');
});

test('MCP client follows same-origin redirects only', async () => {
  const init = (id) => Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
  const seen = [];
  const sameOrigin = async (url, opts) => {
    seen.push(String(url));
    assert.equal(opts.redirect, 'manual');
    if (String(url).endsWith('/mcp')) return new Response(null, { status: 307, headers: { location: '/mcp/' } });
    const msg = JSON.parse(opts.body);
    if (msg.method === 'initialize') return init(msg.id);
    if (msg.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 't' }] } });
    return new Response(null, { status: 202 });
  };
  const tools = await listTools('https://mcp.example.com/mcp', {}, { fetchImpl: sameOrigin });
  assert.deepEqual(tools.map((t) => t.name), ['t']);
  assert.ok(seen.includes('https://mcp.example.com/mcp/'));

  const offsite = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } });
  await assert.rejects(listTools('https://mcp.example.com/mcp', {}, { fetchImpl: offsite }), /redirected to another server/);
});

test('the cron skips an automation that Run now is still working on', async () => {
  const env = kvEnv();
  const now = Date.now();
  env._m.set('auto:index', JSON.stringify(['o']));
  env._m.set('auto:o', JSON.stringify([
    { id: 'busy', task: 't', agent: {}, every: 'day', enabled: true, next: 0, runs: [], running: now - 1000 },
    { id: 'stale', task: 't', agent: {}, every: 'day', enabled: true, next: 0, runs: [], running: now - 3600e3 },
  ]));
  assert.equal(await auto.runDue(env), 1, 'only the automation with a stale marker runs');
});

test('a streamed Google answer may outlast the time-to-first-byte timeout', async () => {
  resetGoogleAiState();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'));
      init.signal.addEventListener('abort', () => c.error(init.signal.reason));
      setTimeout(() => { try { c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n')); c.close(); } catch { /* aborted */ } }, 150);
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  try {
    const { res } = await googleChat({ key: 'k', models: ['gemini-2.5-flash'], timeoutMs: 50, body: { stream: true, messages: [] } });
    const text = await res.text();
    assert.match(text, /\[DONE\]/);
  } finally {
    globalThis.fetch = realFetch;
    resetGoogleAiState();
  }
});

test('Stop reaches the Google model call behind streamCompletion (@search)', async () => {
  resetGoogleAiState();
  const realFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = 'k';
  let chatSignal = null;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) return Response.json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] });
    chatSignal = init.signal;
    return new Response(new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(init.signal.reason)); } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const stop = new AbortController();
    const res = await streamCompletion({ env: {}, system: 's', user: 'u', signal: stop.signal });
    assert.ok(chatSignal, 'the chat request was made');
    assert.equal(chatSignal.aborted, false);
    stop.abort();
    assert.equal(chatSignal.aborted, true, 'aborting the caller aborts the upstream call');
    await res.body?.cancel().catch(() => {});
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
    resetGoogleAiState();
  }
});

test('worker refuses an API body declared larger than 16 MB before any handler runs', async () => {
  const { default: worker, MAX_API_BODY } = await import('../worker.js');
  const req = new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'content-length': String(MAX_API_BODY + 1), 'content-type': 'application/json' }, body: '{}' });
  const res = await worker.fetch(req, { ASSETS: { fetch: () => new Response('') } }, { waitUntil() {} });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('worker answers 405 to a custom method naming an inherited property (no request echo)', async () => {
  const { default: worker } = await import('../worker.js');
  for (const method of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const req = new Request('https://scalvs.app/api/share', { method, headers: { authorization: 'Bearer secret' } });
    const res = await worker.fetch(req, { ASSETS: { fetch: () => new Response('') } }, { waitUntil() {} });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('authorization'), null, method);
  }
});

test('worker caps a chunked API body that declares no size (the stream errors past the cap)', async () => {
  const { limitBody } = await import('../worker.js');
  const chunks = (n, size) => new ReadableStream({
    start(c) { for (let i = 0; i < n; i++) c.enqueue(new Uint8Array(size).fill(0x20)); c.close(); },
  });
  const big = limitBody(new Request('https://scalvs.app/api/run', { method: 'POST', body: chunks(5, 1024), duplex: 'half' }), 4096);
  await assert.rejects(big.text(), /too large/i);
  const small = limitBody(new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'content-type': 'application/json', 'x-k': 'v' }, body: chunks(2, 1024), duplex: 'half' }), 4096);
  assert.equal((await small.text()).length, 2048);
  assert.equal(small.headers.get('x-k'), 'v');
  const get = new Request('https://scalvs.app/api/sync');
  assert.equal(limitBody(get), get, 'a request without a body is passed as it is');
});

test('worker answers a chunked API body past 16 MB as a bad body, not by holding it whole', async () => {
  const { default: worker, MAX_API_BODY } = await import('../worker.js');
  let sent = 0;
  const body = new ReadableStream({
    pull(c) {
      if (sent > MAX_API_BODY + 32 * 1024 * 1024) return c.close();
      const chunk = new Uint8Array(1024 * 1024).fill(0x20); sent += chunk.length; c.enqueue(chunk);
    },
  });
  const req = new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' });
  const env = { ASSETS: { fetch: () => new Response('') }, AI: { run: async () => ({ response: 'x' }) } };
  const res = await worker.fetch(req, env, { waitUntil() {} });
  assert.equal(res.status, 400);
  assert.ok(sent > MAX_API_BODY, 'the body was read up to the cap');
  assert.ok(sent <= MAX_API_BODY + 4 * 1024 * 1024, 'reading stopped near the cap');
});

test('the vault seals and opens a copy as large as a full sync doc (no stack overflow)', async () => {
  const { seal, open } = await import('../api/_vault.js');
  const big = { text: 'é'.repeat(200_000) }; // ~400 KB of JSON, past the old ~200 KB limit
  assert.deepEqual(await open({}, await seal({}, big)), big);
});

test('splitThinking is linear and keeps its split', async () => {
  const { splitThinking } = await import('../api/grok.js');
  assert.deepEqual(splitThinking('  <think> plan </think>\n answer '), { thinking: 'plan', answer: 'answer' });
  assert.deepEqual(splitThinking('plan</think>answer</think>x'), { thinking: 'plan', answer: 'answer</think>x' });
  assert.deepEqual(splitThinking(' just text '), { thinking: '', answer: 'just text' });
  const t = Date.now();
  splitThinking(`${' '.repeat(400_000)}x`);
  assert.ok(Date.now() - t < 1000, 'whitespace without </think> is not rescanned');
});

test('line-wrapped base64 images are joined; non-base64 after the prefix is dropped', async () => {
  const { cleanImages } = await import('../api/grok.js');
  assert.deepEqual(cleanImages(['data:image/png;base64,AAAA\r\nBBBB==', 'data:image/png;base64,<svg>', 'data:image/png;base64,']), ['data:image/png;base64,AAAABBBB==']);
});

test('images with no vision model configured get a clear 400, not a TypeError 502', async () => {
  const saved = { key: process.env.ANTHROPIC_API_KEY, ow: process.env.OPEN_WEIGHTS_URL };
  delete process.env.ANTHROPIC_API_KEY;
  process.env.OPEN_WEIGHTS_URL = 'https://ow.example/v1';
  try {
    const res = await runPOST(new Request('https://scalvs.app/api/run', { method: 'POST', body: JSON.stringify({ task: 'what is this', images: ['data:image/png;base64,AAAA'] }) }), {});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /vision model/);
  } finally {
    if (saved.ow === undefined) delete process.env.OPEN_WEIGHTS_URL; else process.env.OPEN_WEIGHTS_URL = saved.ow;
    if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
  }
});
