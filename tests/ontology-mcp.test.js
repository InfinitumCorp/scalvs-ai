// Ontology MCP server (JSON-RPC over HTTP): handshake, tool listing, calls, errors, policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY']) delete process.env[k];
const onto = await import('../api/ontology.js');
const { handleMcpMessage } = await import('../api/ontology/mcp.ts');

const ORIGIN = 'https://scalvs.test';
const cookie = 'a'.repeat(42) + 'M';
const env = (() => {
  const m = new Map();
  return { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } } };
})();
const rpc = async (body, { raw, method = 'POST' } = {}) => {
  const res = await onto.handle(new Request(`${ORIGIN}/api/ontology/mcp`, {
    method,
    headers: { 'content-type': 'application/json', cookie: `scalvs_sid=${cookie}` },
    body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined,
  }), env);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};
const api = (path, body) => onto.handle(new Request(ORIGIN + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: `scalvs_sid=${cookie}`, origin: ORIGIN },
  body: JSON.stringify(body),
}), env).then((r) => r.json());

test('initialize negotiates version; notifications get 202 and no body', async () => {
  const a = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(a.status, 200);
  assert.equal(a.data.result.protocolVersion, '2025-03-26');
  assert.ok(a.data.result.capabilities.tools);
  const b = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.equal(b.data.result.protocolVersion, '2025-06-18');
  const n = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(n.status, 202);
  assert.equal(n.data, null);
});

test('tools/list exposes the descriptors incl. action tools', async () => {
  const r = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const names = r.data.result.tools.map((t) => t.name);
  for (const n of ['ontology_describe', 'ontology_search_objects', 'ontology_action_qualify_lead']) assert.ok(names.includes(n), n);
  assert.ok(r.data.result.tools.every((t) => t.inputSchema?.type === 'object'));
});

test('tools/call runs as the agent: reads redacted, qualify_lead allowed, assign_owner refused', async () => {
  await api('/api/ontology/objects/Lead', { id: 'L1', name: 'Ada', email: 'ada@example.test', owner: 'sam', status: 'new', source: 'web', score: 50 });
  const read = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ontology_read_object', arguments: { type: 'Lead', id: 'L1' } } });
  assert.equal(read.data.result.isError, false);
  const obj = JSON.parse(read.data.result.content[0].text);
  assert.ok(!JSON.stringify(obj).includes('sam'), 'owner hidden from agent');

  const dry = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'ontology_action_qualify_lead', arguments: { objectId: 'L1', params: { score: 80 }, dryRun: true } } });
  assert.equal(dry.data.result.isError, false);

  const denied = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'ontology_action_assign_owner', arguments: { objectId: 'L1', params: { owner: 'x' } } } });
  assert.equal(denied.data.result.isError, true);
  assert.equal(JSON.parse(denied.data.result.content[0].text).code, 'forbidden');
});

test('protocol faults use JSON-RPC error codes', async () => {
  assert.equal((await rpc(null, { raw: '{nope' })).data.error.code, -32700);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 7, method: 'nope' })).data.error.code, -32601);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'ghost' } })).data.error.code, -32602);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: {} })).data.error.code, -32602);
  assert.equal((await rpc({ id: 1, method: 'ping' })).data.error.code, -32600);
  assert.equal((await rpc([])).status, 400);
  assert.equal((await rpc(null, { method: 'GET' })).status, 405);
});

test('batches return replies only for requests', async () => {
  const r = await rpc([
    { jsonrpc: '2.0', id: 10, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 11, method: 'ping' },
  ]);
  assert.deepEqual(r.data.map((x) => x.id), [10, 11]);
});

test('handleMcpMessage rethrows non-ontology faults', async () => {
  const backend = { list: () => [{ name: 't', description: '', inputSchema: { type: 'object' } }], call: async () => { throw new TypeError('boom'); } };
  await assert.rejects(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 't' } }, backend), TypeError);
});

test('ping succeeds, unknown method and empty batch are JSON-RPC errors', async () => {
  const p = await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.equal(p.status, 200);
  assert.equal(p.data.id, 7);
  assert.ok(p.data.result && !p.data.error);
  const u = await rpc({ jsonrpc: '2.0', id: 8, method: 'no/such/method' });
  assert.equal(u.data.error.code, -32601);
  const e = await rpc([]);
  assert.ok(e.data.error, 'empty batch must be rejected');
  assert.equal(e.data.error.code, -32600);
});

test('handleMcpMessage: unknown method, bad arguments type and notifications', async () => {
  const backend = { list: () => [{ name: 't', description: 'd', inputSchema: {} }], call: async () => ({ ok: true }) };
  const unknown = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'nope' }, backend);
  assert.equal(unknown.error.code, -32601);
  const bad = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 't', arguments: [] } }, backend);
  assert.equal(bad.error.code, -32602);
  assert.equal(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, backend), null);
  const ok = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 't' } }, backend);
  assert.equal(ok.result.isError, false);
});

test('tools/list advertises every tool with an object inputSchema', async () => {
  const r = await rpc({ jsonrpc: '2.0', id: 20, method: 'tools/list' });
  const tools = r.data.result.tools;
  assert.ok(Array.isArray(tools) && tools.length > 0);
  const names = tools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, 'tool names must be unique');
  for (const t of tools) {
    assert.equal(typeof t.description, 'string');
    assert.equal(t.inputSchema.type, 'object');
  }
});
