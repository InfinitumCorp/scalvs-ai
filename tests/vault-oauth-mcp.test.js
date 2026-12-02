import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkUrl, seal, open, readSession, sessionCookie, randomId, sha256,
  loadRecord, saveRecord, putPending, takePending,
} from '../api/_vault.js';
import { authorizeUrl, pkce, tokenSet, expiresSoon } from '../api/_oauth.js';
import { mcpSession, listTools, callTool, toolText, AuthRequired } from '../api/_mcp.js';

const env = { CONNECT_SECRET: 'unit-test-secret' };

test('checkUrl allows public https and refuses private, local and credentialed addresses', () => {
  assert.equal(checkUrl('https://mcp.example.com/sse', env).hostname, 'mcp.example.com');
  for (const bad of [
    'http://example.com/', 'https://localhost/', 'https://127.0.0.1/', 'https://10.0.0.5/',
    'https://192.168.1.1/', 'https://172.20.0.1/', 'https://169.254.169.254/', 'https://100.64.0.1/',
    'https://[::1]/', 'https://printer.local/', 'https://db.internal/', 'https://user:pw@example.com/',
    'not a url',
  ]) assert.throws(() => checkUrl(bad, env), undefined, bad);
  assert.equal(checkUrl('http://localhost:8787/x', { SCALVS_ALLOW_LOCAL: '1' }).hostname, 'localhost');
  assert.throws(() => checkUrl('http://10.0.0.5/', { SCALVS_ALLOW_LOCAL: '1' }));
});

test('seal and open round-trip, and a different secret cannot open the record', async () => {
  const text = await seal(env, { a: 1, b: ['x'] });
  assert.ok(!text.includes('unit-test-secret'));
  assert.deepEqual(await open(env, text), { a: 1, b: ['x'] });
  await assert.rejects(open({ CONNECT_SECRET: 'other' }, text));
  const again = await seal(env, { a: 1, b: ['x'] });
  assert.notEqual(text, again, 'a fresh IV every time');
});

test('session cookie is read only when it is 43 url-safe characters', () => {
  const sid = randomId(32);
  assert.equal(sid.length, 43);
  const req = new Request('https://scalvs.app/api/x', { headers: { cookie: `a=1; scalvs_sid=${sid}; b=2` } });
  assert.equal(readSession(req), sid);
  assert.equal(readSession(new Request('https://scalvs.app/', { headers: { cookie: 'scalvs_sid=short' } })), null);
  assert.equal(readSession(new Request('https://scalvs.app/')), null);
  assert.match(sessionCookie(sid, req), /HttpOnly; SameSite=Lax; Max-Age=31536000; Secure$/);
  assert.doesNotMatch(sessionCookie(sid, new Request('http://localhost/')), /Secure/);
});

test('records are stored under a hash of the session id and unknown ids are empty', async () => {
  const sid = randomId(32);
  assert.deepEqual(await loadRecord(env, sid), { connections: {}, custom: [] });
  await saveRecord(env, sid, { connections: { gh: { token: 't' } }, custom: [] });
  assert.equal((await loadRecord(env, sid)).connections.gh.token, 't');
  assert.deepEqual(await loadRecord(env, randomId(32)), { connections: {}, custom: [] });
});

test('pending OAuth state is single use', async () => {
  const state = randomId(16);
  await putPending(env, state, { verifier: 'v' });
  assert.deepEqual(await takePending(env, state), { verifier: 'v' });
  assert.equal(await takePending(env, state), null);
});

test('PKCE challenge is the S256 hash of the verifier and the authorize URL carries it', async () => {
  const { verifier, challenge } = await pkce();
  assert.equal(challenge, await sha256(verifier));
  const url = new URL(authorizeUrl({
    endpoint: 'https://auth.example.com/authorize', clientId: 'c', redirectUri: 'https://scalvs.app/cb',
    state: 's', challenge, scope: 'read', resource: 'https://mcp.example.com',
  }));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), challenge);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('resource'), 'https://mcp.example.com');
});

test('tokenSet keeps the old refresh token and scope, and expiresSoon looks 60 s ahead', () => {
  const t = tokenSet({ access_token: 'a', expires_in: 3600 }, { refresh_token: 'r', scope: 'x' });
  assert.equal(t.refresh_token, 'r');
  assert.equal(t.scope, 'x');
  assert.ok(t.expires_at > Date.now());
  assert.equal(expiresSoon(t), false);
  assert.equal(expiresSoon({ expires_at: Date.now() + 1000 }), true);
  assert.equal(expiresSoon({ access_token: 'no expiry' }), false);
});

const json = (body, headers = {}) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });
const sse = (body) => new Response(`event: message\r\ndata: ${JSON.stringify(body)}\r\n\r\n`, { headers: { 'content-type': 'text/event-stream' } });

function fakeServer({ tools = [], onCall, stream = false } = {}) {
  const seen = [];
  const reply = stream ? sse : json;
  const fetchImpl = async (url, init) => {
    const msg = JSON.parse(init.body);
    seen.push({ msg, headers: init.headers });
    if (msg.method === 'initialize') return reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26' } }, stream ? {} : { 'mcp-session-id': 'S1' });
    if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (msg.method === 'tools/list') {
      const page = msg.params?.cursor ? 1 : 0;
      return reply({ jsonrpc: '2.0', id: msg.id, result: { tools: [tools[page]].filter(Boolean), nextCursor: page === 0 && tools.length > 1 ? 'next' : undefined } });
    }
    if (msg.method === 'tools/call') return reply({ jsonrpc: '2.0', id: msg.id, result: onCall(msg.params) });
    return json({ jsonrpc: '2.0', id: msg.id, error: { message: 'nope' } });
  };
  return { fetchImpl, seen };
}

test('MCP client initializes, follows the negotiated version and pages through tools', async () => {
  const { fetchImpl, seen } = fakeServer({ tools: [{ name: 'a', description: 'A' }, { name: 'b', inputSchema: 'bad' }] });
  const tools = await listTools('https://mcp.example.com/', { authorization: 'Bearer t' }, { fetchImpl });
  assert.deepEqual(tools.map((t) => t.name), ['a', 'b']);
  assert.deepEqual(tools[1].inputSchema, { type: 'object', properties: {} });
  const list = seen.find((s) => s.msg.method === 'tools/list');
  assert.equal(list.headers['mcp-session-id'], 'S1');
  assert.equal(list.headers['mcp-protocol-version'], '2025-03-26');
});

test('MCP tool calls work over SSE (CRLF framed) and report isError', async () => {
  const { fetchImpl } = fakeServer({ stream: true, onCall: (p) => ({ content: [{ type: 'text', text: `hi ${p.arguments.who}` }], isError: true }) });
  const out = await callTool('https://mcp.example.com/', {}, 'greet', { who: 'you' }, { fetchImpl });
  assert.deepEqual(out, { text: 'hi you', isError: true });
});

test('MCP 401 and credential-less 403 mean sign-in, a token-bearing plain 403 is an error', async () => {
  const www = 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"';
  const f = (status) => async () => new Response('x', { status, headers: { 'www-authenticate': www } });
  const err = await mcpSession('https://m.example.com/', {}, { fetchImpl: f(401) }).initialize().catch((e) => e);
  assert.ok(err instanceof AuthRequired);
  assert.equal(err.wwwAuthenticate, www);
  assert.ok(await mcpSession('https://m.example.com/', {}, { fetchImpl: f(403) }).initialize().catch((e) => e) instanceof AuthRequired);
  const plain = async () => new Response('forbidden', { status: 403 });
  const e2 = await mcpSession('https://m.example.com/', { authorization: 'Bearer t' }, { fetchImpl: plain }).initialize().catch((e) => e);
  assert.ok(!(e2 instanceof AuthRequired));
  assert.match(e2.message, /403/);
});

test('toolText joins text, resources and notes images, falling back to structured content', () => {
  assert.equal(toolText({ content: [
    { type: 'text', text: 'a' }, { type: 'resource', resource: { text: 'b' } },
    { type: 'resource_link', name: 'n', uri: 'u://x' }, { type: 'image' },
  ] }), 'a\nb\n[n] u://x\n[image]');
  assert.equal(toolText({ content: [], structuredContent: { k: 1 } }), '{"k":1}');
});
