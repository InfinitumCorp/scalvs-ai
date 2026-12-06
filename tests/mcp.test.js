import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpSession, listTools, callTool, toolText, AuthRequired } from '../api/_mcp.js';

const rpc = (id, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' } });

// A scripted MCP server: answers by JSON-RPC method.
function server(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const msg = JSON.parse(init.body);
    calls.push({ msg, headers: init.headers });
    if (msg.id === undefined) return new Response(null, { status: 202 });
    return handlers[msg.method](msg);
  };
  return { fetchImpl, calls };
}

test('listTools initializes, paginates and normalizes tools', async () => {
  const { fetchImpl, calls } = server({
    initialize: (m) => rpc(m.id, { protocolVersion: '2025-03-26' }),
    'tools/list': (m) => m.params.cursor
      ? rpc(m.id, { tools: [{ name: 'b', description: 'x'.repeat(2000), inputSchema: 'bad' }] })
      : rpc(m.id, { tools: [{ name: 'a', inputSchema: { type: 'object', properties: { q: {} } } }], nextCursor: 'c2' }),
  });
  const tools = await listTools('https://m.example.com/mcp', { authorization: 'Bearer t' }, { fetchImpl });
  assert.deepEqual(tools.map((t) => t.name), ['a', 'b']);
  assert.equal(tools[1].description.length, 1000);
  assert.deepEqual(tools[1].inputSchema, { type: 'object', properties: {} });
  // session id and negotiated version are sent on later calls
  const last = calls.at(-1).headers;
  assert.equal(last['mcp-session-id'], 'sess-1');
  assert.equal(last['mcp-protocol-version'], '2025-03-26');
  assert.equal(calls[1].msg.method, 'notifications/initialized');
});

test('callTool returns text and error flag', async () => {
  const { fetchImpl } = server({
    initialize: (m) => rpc(m.id, {}),
    'tools/call': (m) => rpc(m.id, { isError: true, content: [{ type: 'text', text: `boom ${m.params.name}` }] }),
  });
  assert.deepEqual(await callTool('https://m.example.com/mcp', {}, 'x', undefined, { fetchImpl }), { text: 'boom x', isError: true });
});

test('SSE replies are parsed and unrelated events skipped', async () => {
  const sse = (id) => new Response(
    `data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: not json\n\ndata: {"jsonrpc":"2.0","id":${id},"result":{"ok":1}}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
  const s = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => sse(1) });
  assert.deepEqual(await s.request('ping'), { ok: 1 });
  const closed = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => new Response('data: {"id":9,"result":{}}\n\n', { headers: { 'content-type': 'text/event-stream' } }) });
  await assert.rejects(closed.request('ping'), /closed the stream/);
});

test('401 raises AuthRequired with the challenge; 403 only when unauthenticated or invalid_token', async () => {
  const www = 'Bearer resource_metadata="https://m.example.com/x"';
  const s401 = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => new Response('', { status: 401, headers: { 'www-authenticate': www } }) });
  await assert.rejects(s401.request('x'), (e) => e instanceof AuthRequired && e.wwwAuthenticate === www);
  const s403 = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => new Response('', { status: 403 }) });
  await assert.rejects(s403.request('x'), AuthRequired);
  const forbidden = mcpSession('https://m.example.com/mcp', { authorization: 'Bearer t' }, { fetchImpl: async () => new Response('nope', { status: 403 }) });
  await assert.rejects(forbidden.request('x'), /answered 403/);
});

test('JSON-RPC errors and HTTP failures surface readable messages', async () => {
  const err = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => new Response(JSON.stringify({ id: 1, error: { message: 'bad params' } }), { headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(err.request('x'), /Connector error: bad params/);
  const http = mcpSession('https://m.example.com/mcp', {}, { fetchImpl: async () => new Response('down', { status: 502 }) });
  await assert.rejects(http.request('x'), /answered 502: down/);
});

test('toolText flattens content blocks and falls back to structured content', () => {
  assert.equal(toolText({ content: [
    { type: 'text', text: 'hi' },
    { type: 'resource', resource: { text: 'doc' } },
    { type: 'resource_link', name: 'f', uri: 'file:///f' },
    { type: 'image' },
  ] }), 'hi\ndoc\n[f] file:///f\n[image]');
  assert.equal(toolText({ structuredContent: { a: 1 } }), '{"a":1}');
  assert.equal(toolText(null), '');
});
