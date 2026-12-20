// Browser Google client: googleStatus normalisation and googlePost error handling, against a stubbed fetch.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { googleStatus, googlePost, connectorMode } from '../src/google.js';

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('googleStatus normalises connector flags to booleans', async () => {
  globalThis.fetch = async () => json({ configured: true, connectors: { gmail: 1, drive: false } });
  assert.deepEqual(await googleStatus(), {
    configured: true, connectors: { gmail: true, drive: false, calendar: false },
  });
});

test('googleStatus is unconfigured unless configured is exactly true', async () => {
  for (const body of [{ configured: 'yes' }, { configured: false }, null]) {
    globalThis.fetch = async () => json(body);
    assert.deepEqual(await googleStatus(), { configured: false, connectors: {} });
  }
});

test('googleStatus falls back when fetch or JSON parsing fails', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.deepEqual(await googleStatus(), { configured: false, connectors: {} });
  globalThis.fetch = async () => new Response('<html>', { status: 502 });
  assert.deepEqual(await googleStatus(), { configured: false, connectors: {} });
});

test('googlePost sends JSON and returns the parsed body', async () => {
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return json({ ok: true }); };
  assert.deepEqual(await googlePost('api/google/x', { a: 1 }), { ok: true });
  assert.equal(seen.url, 'api/google/x');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.body, '{"a":1}');
  await googlePost('api/google/x');
  assert.equal(seen.init.body, '{}');
});

test('googlePost throws the server error, or a status fallback', async () => {
  globalThis.fetch = async () => json({ error: 'nope' }, 403);
  await assert.rejects(googlePost('p', {}), /nope/);
  globalThis.fetch = async () => new Response('x', { status: 500 });
  await assert.rejects(googlePost('p', {}), /Request failed \(500\)/);
});

test('googlePost reads a JSON null body as empty instead of returning null', async () => {
  globalThis.fetch = async () => json(null);
  assert.deepEqual(await googlePost('p', {}), {});
  globalThis.fetch = async () => json(null, 500);
  await assert.rejects(googlePost('p', {}), /Request failed \(500\)/);
});

test('connectorMode stays simulated for unknown ids or unconfigured servers', () => {
  assert.deepEqual(connectorMode({ configured: true, connectors: { gmail: true } }, 'gmail', false), { mode: 'google', on: true });
  assert.deepEqual(connectorMode({ configured: true, connectors: {} }, 'slack', true), { mode: 'simulated', on: true });
  assert.deepEqual(connectorMode(null, 'gmail', 0), { mode: 'simulated', on: false });
});

test('googlePost falls back to the status message when an error body is JSON null', async () => {
  globalThis.fetch = async () => new Response('null', { status: 502 });
  await assert.rejects(googlePost('p', {}), /Request failed \(502\)/);
});
