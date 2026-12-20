// api/_mcp.js: session handshake, headers, auth errors, redirects, listTools/callTool, toolText.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpSession, listTools, callTool, toolText, AuthRequired } from '../api/_mcp.js';

const URL_ = 'https://mcp.example/mcp';
const json = (body, init = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });

// A fake server: handler(msg, headers) returns the JSON-RPC result for requests.
function server(handler, { sessionId = 'sess-1', protocol = '2025-06-18' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const msg = JSON.parse(init.body);
    calls.push({ url: String(url), msg, headers: init.headers, redirect: init.redirect });
    if (msg.id === undefined) return new Response(null, { status: 202 });
    if (msg.method === 'initialize') return json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: protocol, capabilities: {} } }, { headers: { 'mcp-session-id': sessionId } });
    return json({ jsonrpc: '2.0', id: msg.id, result: handler(msg) });
  };
  return { calls, fetchImpl };
}

test('initialize sends initialized, then reuses the session id and negotiated protocol', async () => {
  const s = server(() => ({ tools: [{ name: 'a' }] }), { protocol: '2025-03-26' });
  await listTools(URL_, { authorization: 'Bearer x' }, { fetchImpl: s.fetchImpl });
  assert.deepEqual(s.calls.map((c) => c.msg.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.equal(s.calls[0].headers['mcp-session-id'], undefined);
  assert.equal(s.calls[0].msg.params.clientInfo.name, 'SCALVS.ai');
  for (const c of s.calls.slice(1)) {
    assert.equal(c.headers['mcp-session-id'], 'sess-1');
    assert.equal(c.headers['mcp-protocol-version'], '2025-03-26');
  }
  assert.ok(s.calls.every((c) => c.headers.authorization === 'Bearer x' && c.redirect === 'manual'));
  assert.match(s.calls[0].headers.accept, /text\/event-stream/);
});

test('listTools follows cursors, stops at 10 pages, drops unusable entries and trims descriptions', async () => {
  let pages = 0;
  const s = server((msg) => {
    pages++;
    return { tools: [{ name: `t${pages}`, description: 'd'.repeat(2000) }, { description: 'no name' }, null, { name: 42 }], nextCursor: `c${pages}` };
  });
  const tools = await listTools(URL_, {}, { fetchImpl: s.fetchImpl });
  assert.equal(pages, 10);
  assert.equal(tools.length, 10);
  assert.equal(tools[0].description.length, 1000);
  assert.deepEqual(tools[0].inputSchema, { type: 'object', properties: {} });
  assert.deepEqual(tools[0].annotations, {});
  assert.equal(s.calls.filter((c) => c.msg.method === 'tools/list')[1].msg.params.cursor, 'c1');
});

test('listTools tolerates a non-array tools field', async () => {
  const s = server(() => ({ tools: { name: 'x' } }));
  assert.deepEqual(await listTools(URL_, {}, { fetchImpl: s.fetchImpl }), []);
});

test('callTool passes name and arguments and returns text and isError', async () => {
  const s = server((msg) => ({ content: [{ type: 'text', text: `hi ${msg.params.arguments.who}` }], isError: true }));
  const r = await callTool(URL_, {}, 'greet', { who: 'bob' }, { fetchImpl: s.fetchImpl });
  assert.deepEqual(r, { text: 'hi bob', isError: true });
  assert.equal(s.calls.at(-1).msg.params.name, 'greet');
});

test('a JSON-RPC error and a non-2xx status become readable errors', async () => {
  const rpcErr = async (_u, init) => {
    const msg = JSON.parse(init.body);
    return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } });
  };
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: rpcErr }).initialize(), /Connector error: nope/);
  const status = async () => new Response('x'.repeat(5000), { status: 500 });
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: status }).initialize(), (e) => /Connector answered 500: x+$/.test(e.message) && e.message.length < 200);
  const notJson = async () => new Response('<html>', { headers: { 'content-type': 'application/json' } });
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: notJson }).initialize(), /not JSON/);
  const scalar = async () => json(7);
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: scalar }).initialize(), /not JSON/);
});

test('401 always, and 403 without credentials, ask for sign-in with the challenge', async () => {
  const www = 'Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource"';
  const f401 = async () => new Response('', { status: 401, headers: { 'www-authenticate': www } });
  await assert.rejects(mcpSession(URL_, { authorization: 'Bearer x' }, { fetchImpl: f401 }).initialize(), (e) => e instanceof AuthRequired && e.wwwAuthenticate === www);
  const f403 = async () => new Response('', { status: 403 });
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: f403 }).initialize(), AuthRequired);
});

test('403 with credentials signs in again only for token errors', async () => {
  const bad = async () => new Response('', { status: 403, headers: { 'www-authenticate': 'Bearer error="insufficient_scope"' } });
  await assert.rejects(mcpSession(URL_, { authorization: 'Bearer x' }, { fetchImpl: bad }).initialize(), AuthRequired);
  const forbidden = async () => new Response('denied', { status: 403 });
  await assert.rejects(mcpSession(URL_, { authorization: 'Bearer x' }, { fetchImpl: forbidden }).initialize(), (e) => !(e instanceof AuthRequired) && /answered 403/.test(e.message));
});

test('same-origin redirects stop after 3 hops; a bad Location is refused', async () => {
  let hops = 0;
  const loop = async () => { hops++; return new Response(null, { status: 307, headers: { location: `/mcp${hops}` } }); };
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: loop }).initialize(), /redirected/);
  assert.equal(hops, 4);
  const broken = async () => new Response(null, { status: 302, headers: { location: 'http://[bad' } });
  await assert.rejects(mcpSession(URL_, {}, { fetchImpl: broken }).initialize(), /redirected/);
});

test('toolText joins text, resources and links, notes images, falls back to structured content', () => {
  assert.equal(toolText({ content: [
    { type: 'text', text: 'a' }, { type: 'resource', resource: { text: 'b' } },
    { type: 'resource_link', name: 'doc', uri: 'https://x/y' }, { type: 'image', data: '...' },
    { type: 'text' }, null, 'junk',
  ] }), 'a\nb\n[doc] https://x/y\n[image]');
  assert.equal(toolText({ content: [], structuredContent: { n: 1 } }), '{"n":1}');
  assert.equal(toolText({ content: 'not an array' }), '');
  assert.equal(toolText(undefined), '');
});

test('listTools replaces an array or string inputSchema/annotations with the defaults', async () => {
  const s = server(() => ({ tools: [{ name: 'a', inputSchema: [], annotations: 'x' }, { name: 'b', inputSchema: 'str', annotations: [1] }] }));
  const tools = await listTools(URL_, {}, { fetchImpl: s.fetchImpl });
  for (const t of tools) {
    assert.deepEqual(t.inputSchema, { type: 'object', properties: {} });
    assert.deepEqual(t.annotations, {});
  }
});
