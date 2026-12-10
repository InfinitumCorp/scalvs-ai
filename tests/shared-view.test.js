// src/views/shared.js: a slow answer for an earlier link never replaces the chat now open; odd steps are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { hash: '#/shared?id=a' };
const pending = {};
globalThis.fetch = (url) => new Promise((resolve) => { pending[new URL(url, 'https://x.test').searchParams.get('id')] = resolve; });
const view = await import('../src/views/shared.js');
const tick = () => new Promise((r) => setTimeout(r, 0));

test('the answer for an earlier link does not replace the open one', async () => {
  view.render();
  globalThis.location.hash = '#/shared?id=b';
  view.render();
  pending.b(Response.json({ task: 'B task', createdAt: 1, steps: [null, { name: 'Agent', output: 'B out' }] }));
  await tick(); await tick();
  pending.a(Response.json({ task: 'A task', createdAt: 1, steps: [{ name: 'Agent', output: 'A out' }] }));
  await tick(); await tick();
  const html = view.render();
  assert.match(html, /B task/);
  assert.doesNotMatch(html, /A task/);
});

test('an error that is not text reads as "Not found", not "[object Object]"', async () => {
  globalThis.location.hash = '#/shared?id=c';
  view.render();
  pending.c(Response.json({ error: { code: 404 } }, { status: 404 }));
  await tick(); await tick();
  assert.match(view.render(), /Not found/);
});
