// /api/share: what a shared snapshot may store, and how a damaged one is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { share } from '../api/grok.js';

const ORIGIN = 'https://scalvs.test';
const kvEnv = () => {
  const m = new Map();
  return { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
};
const post = (env, body, headers = {}) => share(new Request(`${ORIGIN}/api/share`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body),
}), env);
const stored = async (env, res) => JSON.parse(env._m.get(`share:${(await res.json()).id}`));
const png = (n) => `data:image/png;base64,${'A'.repeat(n)}`;

test('share keeps raster images and drops SVG or malformed data URLs', async () => {
  const env = kvEnv();
  const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`;
  const res = await post(env, { task: 't', steps: [
    { name: 'a', output: 'x', image: png(8) },
    { name: 'b', output: 'x', image: svg },
    { name: 'c', output: 'x', image: 'data:image/png;base64,<script>' },
  ] });
  assert.equal(res.status, 200);
  const snap = await stored(env, res);
  assert.equal(snap.steps[0].image, png(8));
  assert.equal(snap.steps[1].image, undefined);
  assert.equal(snap.steps[2].image, undefined);
});

test('share stores at most ~4 MB of images per snapshot', async () => {
  const env = kvEnv();
  const steps = Array.from({ length: 8 }, (_, i) => ({ name: `s${i}`, output: 'x', image: png(1_400_000) }));
  const res = await post(env, { task: 't', steps });
  assert.equal(res.status, 200);
  const snap = await stored(env, res);
  const total = snap.steps.reduce((n, s) => n + (s.image?.length || 0), 0);
  assert.ok(total <= 4_000_000, `stored ${total} image chars`);
  assert.equal(snap.steps.filter((s) => s.image).length, 2);
});

test('share refuses a body that declares more than the limit', async () => {
  const res = await share(new Request(`${ORIGIN}/api/share`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'content-length': '20000000' }, body: '{}',
  }), kvEnv());
  assert.equal(res.status, 413);
});

test('a damaged stored snapshot reads as not found, not a crash', async () => {
  const env = kvEnv();
  env._m.set('share:abcdefghij12', '{not json');
  const res = await share(new Request(`${ORIGIN}/api/share?id=abcdefghij12`), env);
  assert.equal(res.status, 404);
});

test('share refuses an oversized chunked body (no content-length)', async () => {
  let pulled = 0;
  const body = new ReadableStream({ pull(c) { pulled++; if (pulled > 400) { c.close(); return; } c.enqueue(new Uint8Array(64 * 1024).fill(32)); } });
  const res = await share(new Request(`${ORIGIN}/api/share`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body, duplex: 'half' }), kvEnv());
  assert.equal(res.status, 413);
  assert.ok(pulled < 400, `pulled ${pulled} chunks`);
});
