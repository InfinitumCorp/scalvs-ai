import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';
import { hasBrowser, browserTool } from '../api/_browser.js';

const assets = { fetch: async (r) => new Response(`asset:${new URL(r.url).pathname}`) };
const call = (path, init = {}, env = {}) => worker.fetch(new Request(`https://scalvs.test${path}`, init), { ASSETS: assets, ...env }, {});

test('worker: non-API paths are served from static assets', async () => {
  const res = await call('/index.html');
  assert.equal(await res.text(), 'asset:/index.html');
  assert.equal(await (await call('/api/nope')).text(), 'asset:/api/nope');
});

test('worker: unsupported method on a known route is 405 with security headers', async () => {
  const res = await call('/api/imagine', { method: 'GET' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('worker: trailing slash resolves the route', async () => {
  const res = await call('/api/imagine/', { method: 'GET' });
  assert.equal(res.status, 405);
});

test('worker: POST rate limit returns 429 with retry-after, keyed by client IP', async () => {
  let key;
  const API_LIMIT = { limit: async (o) => { key = o.key; return { success: false }; } };
  const res = await call('/api/imagine', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4' }, body: '{}' }, { API_LIMIT });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.equal(key, '1.2.3.4');
  assert.match((await res.json()).error, /Too many requests/);
});

test('worker: rate limit does not apply to GET and falls back to "unknown" IP', async () => {
  let n = 0; let key;
  const API_LIMIT = { limit: async (o) => { n++; key = o.key; return { success: false }; } };
  await call('/api/imagine', { method: 'GET' }, { API_LIMIT });
  assert.equal(n, 0);
  await call('/api/imagine', { method: 'POST', body: '{}' }, { API_LIMIT });
  assert.equal(key, 'unknown');
});

test('worker: connectors and automations prefixes are routed to their handlers', async () => {
  const a = await call('/api/automations', { method: 'GET' });
  assert.notEqual(await a.clone().text(), 'asset:/api/automations');
  const c = await call('/api/oauth/callback', { method: 'GET' });
  assert.notEqual(await c.clone().text(), 'asset:/api/oauth/callback');
});

test('browser: hasBrowser reflects the BROWSER binding', () => {
  assert.equal(hasBrowser({}), false);
  assert.equal(hasBrowser(undefined), false);
  assert.equal(hasBrowser({ BROWSER: {} }), true);
});

test('browser: tool shape and refusing to run without a page is clean', async () => {
  const { tool, shots, close } = browserTool({ BROWSER: {} });
  assert.equal(tool.name, 'browser');
  assert.equal(tool.inputSchema.type, 'object');
  assert.deepEqual(shots, []);
  assert.deepEqual(tool.inputSchema.properties.steps.items.properties.action.enum, ['click', 'type', 'press', 'scroll', 'wait']);
  await close(); // never throws without a browser
});
