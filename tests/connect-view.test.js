import { test } from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)) };
globalThis.location = { hash: '#/connect' };
globalThis.window = globalThis.window || {};
const connect = await import('../src/views/connect.js');

const list = (connections = {}, custom = []) => ({ catalog: [], custom, connections });
const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const conn = { id: 'c_x', name: 'Mine', auth: 'none', connectedAt: 1, error: null, tools: [{ name: 'lookup', description: '', readOnly: true, enabled: true }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

test('a change made after the first list failed to load asks for the list again instead of crashing', async () => {
  globalThis.fetch = async () => respond({ error: 'Service unavailable' }, 503);
  await connect.load();
  assert.match(connect.render(), /Connectors are unavailable/);

  globalThis.fetch = async () => respond(list({ c_x: conn }, [{ id: 'c_x', name: 'Mine', url: 'https://example.com/mcp' }]));
  assert.doesNotThrow(() => connect.applied((rm) => { rm.connections.c_x = conn; }));
  await tick(); await tick();
  const html = connect.render();
  assert.doesNotMatch(html, /Connectors are unavailable/);
  assert.match(html, /Mine/);
  assert.match(html, /data-action="disconnect" data-id="c_x"/);
});

test('a list asked for before a change does not bring the old state back', async () => {
  globalThis.fetch = async () => respond(list({ c_x: conn }));
  await connect.load();
  let release;
  globalThis.fetch = () => new Promise((r) => { release = r; }); // an older list, still on its way
  const stale = connect.load();
  const fresh = list({});
  globalThis.fetch = async () => respond(fresh); // the server after the disconnect
  connect.applied((rm) => { delete rm.connections.c_x; });
  await tick(); await tick();
  release(respond(list({ c_x: conn })));
  await stale;
  assert.doesNotMatch(connect.render(), /data-action="disconnect" data-id="c_x"/);
});
