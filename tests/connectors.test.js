// End-to-end connector tests against a local mock MCP server + OAuth authorization server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

process.env.SCALVS_ALLOW_LOCAL = '1';
const { handle, agentTools } = await import('../api/connectors.js');
const { POST: runPost } = await import('../api/run.js');
const { checkUrl } = await import('../api/_vault.js');

const APP = 'http://localhost:8788';
let base;
let server;
const challenges = new Map();
const calls = [];
const refreshes = [];
const usedRefresh = new Set();
const TOOLS = [
  { name: 'search_notes', description: 'Search notes', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }, annotations: { readOnlyHint: true } },
  { name: 'create_note', description: 'Create a note', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: false } },
];
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function rpc(req, res, body, { sse = false } = {}) {
  const msg = JSON.parse(body);
  if (!('id' in msg)) { res.writeHead(202).end(); return; }
  let result;
  if (msg.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } };
  else if (msg.method === 'tools/list') result = { tools: TOOLS };
  else if (msg.method === 'tools/call') { calls.push(msg.params); result = { content: [{ type: 'text', text: `found: ${msg.params.arguments.q}` }] }; }
  const reply = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'tools/call' && msg.params.arguments?.q === 'slow' && !rpc.slowDone) {
    rpc.slowDone = true; // answer once, a little later (a slow remote tool)
    setTimeout(() => rpc(req, res, body, { sse }), 150);
    return;
  }
  if (sse && msg.method === 'tools/call') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
    res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\nevent: message\ndata: ${reply}\n\n`);
  } else {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' }).end(reply);
  }
}

before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const url = new URL(req.url, base);
    const auth = req.headers.authorization || '';
    if (url.pathname === '/mcp' && req.method === 'POST') {
      if (auth !== 'Bearer good-token') {
        res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
        return;
      }
      return rpc(req, res, body, { sse: true });
    }
    if (url.pathname === '/open-mcp' && req.method === 'POST') return rpc(req, res, body);
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base] }));
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
      }));
    }
    if (url.pathname === '/register' && req.method === 'POST') {
      const reg = JSON.parse(body);
      assert.deepEqual(reg.redirect_uris, [`${APP}/api/oauth/callback`]);
      return res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: 'cid-123', token_endpoint_auth_method: 'none' }));
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code') {
        const expected = challenges.get(p.get('code'));
        const actual = b64url(createHash('sha256').update(p.get('code_verifier')).digest());
        if (!expected || expected !== actual || p.get('client_id') !== 'cid-123') {
          return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        }
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'good-token', refresh_token: 'r1', expires_in: 3600, token_type: 'Bearer' }));
      }
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token').startsWith('rot-')) {
        // Rotating refresh tokens: each one works once.
        refreshes.push(p.get('refresh_token'));
        if (usedRefresh.has(p.get('refresh_token'))) return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        usedRefresh.add(p.get('refresh_token'));
        await new Promise((r) => setTimeout(r, 30));
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: `fresh-${refreshes.length}`, refresh_token: `rot-${refreshes.length}`, expires_in: 3600 }));
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let cookie;
const req = (path, { method = 'GET', body, headers = {} } = {}) => new Request(`${APP}${path}`, {
  method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json', origin: APP } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});
const call = async (path, opts) => handle(req(path, opts), {});

test('full MCP OAuth flow: discover, register, PKCE, callback, tools, call', async () => {
  const first = await call('/api/connectors');
  cookie = first.headers.get('set-cookie').split(';')[0];
  const list = await first.json();
  assert.ok(list.catalog.some((c) => c.id === 'notion'));
  assert.equal(list.catalog.find((c) => c.id === 'gmail').ready, false); // no Google app configured

  const { custom } = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Mock Notes', url: `${base}/mcp` } })).json();
  const started = await (await call(`/api/connectors/${custom.id}/connect`, { method: 'POST', body: {} })).json();
  const auth = new URL(started.redirect);
  assert.equal(auth.origin + auth.pathname, `${base}/authorize`);
  assert.equal(auth.searchParams.get('client_id'), 'cid-123');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('resource'), `${base}/mcp`);

  // the user approves; the server sends them back with a code
  challenges.set('code-1', auth.searchParams.get('code_challenge'));
  const back = await call(`/api/oauth/callback?code=code-1&state=${auth.searchParams.get('state')}`);
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), `${APP}/#/connect?connected=${custom.id}`);

  // a state can only be used once
  const replay = await call(`/api/oauth/callback?code=code-1&state=${auth.searchParams.get('state')}`);
  assert.match(decodeURIComponent(replay.headers.get('location')), /expired/);

  const after = await (await call('/api/connectors')).json();
  const conn = after.connections[custom.id];
  assert.equal(conn.auth, 'oauth');
  assert.deepEqual(conn.tools.map((t) => [t.name, t.enabled]), [['search_notes', true], ['create_note', false]]);
  assert.equal(JSON.stringify(after).includes('good-token'), false, 'tokens never reach the browser');

  const out = await (await call(`/api/connectors/${custom.id}/call`, { method: 'POST', body: { tool: 'search_notes', args: { q: 'budget' } } })).json();
  assert.equal(out.text, 'found: budget'); // answered over an SSE stream

  // tool arguments must be an object: an array is sent as {}
  await call(`/api/connectors/${custom.id}/call`, { method: 'POST', body: { tool: 'search_notes', args: ['q', 'x'] } });
  assert.deepEqual(calls.at(-1).arguments, {});

  // agents only get the tools that are switched on
  const { tools } = await agentTools(req('/api/run'), {});
  assert.deepEqual(tools.map((t) => t.label), ['Mock Notes · search_notes']);
  await call(`/api/connectors/${custom.id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  assert.equal((await agentTools(req('/api/run'), {})).tools.length, 2);
  await call(`/api/connectors/${custom.id}/tools/create_note`, { method: 'POST', body: { enabled: false } });
});

test('agent runs call connected tools (Workers AI function calling)', async () => {
  let round = 0;
  const env = { AI: { async run(_model, input) {
    round += 1;
    if (round === 1) {
      assert.ok(input.tools.some((t) => t.function.name.endsWith('search_notes')));
      return { tool_calls: [{ name: input.tools[0].function.name, arguments: { q: 'Q3 plan' } }] };
    }
    assert.equal(input.messages.at(-1).content, 'found: Q3 plan');
    return { response: 'The Q3 plan note exists.' };
  } } };
  const res = await runPost(new Request(`${APP}/api/run`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ task: 'Find the Q3 plan', agent: { name: 'Atlas' } }) }), env);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.output, /^\*Used Mock Notes · search_notes\*/);
  assert.match(body.output, /The Q3 plan note exists/);
});

test('a queued run uses this browser\'s connected apps, like a direct run', async () => {
  const { POST: jobsPost } = await import('../api/jobs.js');
  const aws = { AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'test-access-key', AWS_SECRET_ACCESS_KEY: 'test-secret-key', AWS_SQS_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123456789012/scalvs-jobs' };
  const saved = Object.fromEntries(Object.keys(aws).map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  let sent = '';
  Object.assign(process.env, aws);
  globalThis.fetch = async (input, init) => {
    if (!String(input?.url || input).startsWith('https://sqs.')) return realFetch(input, init);
    const request = new Request(input, init);
    const target = request.headers.get('x-amz-target');
    if (target === 'AmazonSQS.SendMessage') { sent = (await request.json()).MessageBody; return Response.json({ MessageId: 'm1' }); }
    if (target === 'AmazonSQS.ReceiveMessage') return Response.json({ Messages: [{ ReceiptHandle: 'rh', Body: sent }] });
    return Response.json({});
  };
  try {
    let offered = [];
    const env = { AI: { async run(_model, input) { offered = (input.tools || []).map((t) => t.function.name); return { response: 'Done.' }; } } };
    const post = (body) => jobsPost(new Request(`${APP}/api/jobs`, { method: 'POST', headers: { cookie, origin: APP, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
    const ticket = await (await post({ action: 'enqueue', kind: 'run', payload: { task: 'Find the Q3 plan', agent: { name: 'Atlas' } } })).json();
    assert.equal(sent.includes(cookie.split('=')[1]), false, 'the session never goes into the queue');
    const done = await (await post({ action: 'tick', jobId: ticket.jobId, claim: ticket.claim })).json();
    assert.equal(done.status, 'done');
    assert.ok(offered.some((n) => n.endsWith('search_notes')), 'connected tools are offered to the model');
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('agent tool calls land in the audit trail, without arguments or output', async () => {
  const { audit: trail } = await (await call('/api/connectors/audit')).json();
  const last = trail[0];
  assert.equal(last.tool, 'search_notes');
  assert.equal(last.connector, 'Mock Notes');
  assert.equal(last.write, false);
  assert.equal(last.ok, true);
  assert.equal(last.via, 'run');
  assert.ok(Number.isFinite(last.at));
  assert.doesNotMatch(JSON.stringify(trail), /Q3 plan/);
  const { audit } = await import('../api/connectors.js');
  const rec = {};
  for (let i = 0; i < 250; i++) audit(rec, { tool: `t${i}` });
  assert.equal(rec.audit.length, 200);
  assert.equal(rec.audit[0].tool, 't249');
  assert.equal((await call('/api/connectors/audit', { method: 'DELETE' })).status, 200);
  assert.deepEqual((await (await call('/api/connectors/audit')).json()).audit, []);
});

test('a run saves only its own changes: permission changes and a cleared audit made meanwhile stay', async () => {
  const { connections } = await (await call('/api/connectors')).json();
  const id = Object.keys(connections).find((k) => connections[k].tools?.some((t) => t.name === 'search_notes'));
  assert.ok(id);
  const started = await agentTools(req('/api/run'), {});
  const tool = started.tools.find((t) => t.label.endsWith('search_notes'));
  await tool.run({ q: 'during' });
  // While the run is still going, the person turns the tool off and clears the audit trail.
  await call(`/api/connectors/${id}/tools/search_notes`, { method: 'POST', body: { enabled: false } });
  await tool.run({ q: 'again' });
  await started.save();
  assert.equal((await agentTools(req('/api/run'), {})).tools.some((t) => t.label.endsWith('search_notes')), false);
  const { audit: trail } = await (await call('/api/connectors/audit')).json();
  assert.equal(trail.filter((e) => e.tool === 'search_notes').length >= 2, true);
  await call(`/api/connectors/${id}/tools/search_notes`, { method: 'POST', body: { enabled: true } });
});

test('open servers connect without sign-in; others fall back to a token', async () => {
  const open = (await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Open', url: `${base}/open-mcp` } })).json()).custom;
  const r = await (await call(`/api/connectors/${open.id}/connect`, { method: 'POST', body: {} })).json();
  assert.equal(r.connection.auth, 'none');

  // an API-key server on its own origin, with no OAuth metadata anywhere
  const keyedServer = createServer(async (rq, rs) => {
    const chunks = [];
    for await (const c of rq) chunks.push(c);
    if (rq.url !== '/keyed-mcp' || rq.method !== 'POST') return rs.writeHead(404).end();
    if (rq.headers.authorization !== 'Bearer my-api-key') return rs.writeHead(401).end();
    rpc(rq, rs, Buffer.concat(chunks).toString());
  });
  await new Promise((r) => keyedServer.listen(0, '127.0.0.1', r));
  const keyedBase = `http://127.0.0.1:${keyedServer.address().port}`;
  const keyed = (await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Keyed', url: `${keyedBase}/keyed-mcp` } })).json()).custom;
  const ask = await (await call(`/api/connectors/${keyed.id}/connect`, { method: 'POST', body: {} })).json();
  assert.equal(ask.needsToken, true);
  const bad = await call(`/api/connectors/${keyed.id}/connect`, { method: 'POST', body: { token: 'wrong' } });
  assert.equal(bad.status, 400);
  const good = await (await call(`/api/connectors/${keyed.id}/connect`, { method: 'POST', body: { token: 'my-api-key' } })).json();
  assert.equal(good.connection.auth, 'token');

  await call(`/api/connectors/${keyed.id}/disconnect`, { method: 'POST', body: {} });
  assert.equal((await (await call('/api/connectors')).json()).connections[keyed.id], undefined);
  keyedServer.close();
});

test('native apps explain missing OAuth setup', async () => {
  const r = await call('/api/connectors/gmail/connect', { method: 'POST', body: {} });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /GOOGLE_CLIENT_ID/);
});

test('cross-site requests and other browsers are refused', async () => {
  const r = await call('/api/connectors/custom', { method: 'POST', body: { name: 'x', url: 'https://example.com/mcp' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  const other = await handle(new Request(`${APP}/api/oauth/callback?code=x&state=nope`), {});
  assert.match(decodeURIComponent(other.headers.get('location')), /expired/);
});

test('connector URLs must be public https', () => {
  delete process.env.SCALVS_ALLOW_LOCAL;
  for (const bad of ['http://example.com/mcp', 'https://10.0.0.5/mcp', 'https://192.168.1.2/mcp', 'https://localhost/mcp', 'https://[::1]/mcp', 'https://user:pw@example.com/mcp', 'not a url']) {
    assert.throws(() => checkUrl(bad, {}), undefined, bad);
  }
  assert.equal(checkUrl('https://mcp.notion.com/mcp', {}).hostname, 'mcp.notion.com');
  process.env.SCALVS_ALLOW_LOCAL = '1';
});

test("signed in, connected apps belong to the Cumulus ID; a browser's signed-out connections are never moved in", async () => {
  const { useCidVerifier } = await import('../api/_owner.js');
  useCidVerifier(async (t) => (t === 'tok-w' ? 'cid_w' : null));
  const bearer = (token, extra = {}) => ({ headers: { authorization: `Bearer ${token}`, ...extra } });
  const browser = Object.keys((await (await call('/api/connectors')).json()).connections);
  assert.ok(browser.length > 0);

  // Signing in on this browser shows the account's (empty) record; the browser's tokens stay put.
  assert.deepEqual((await (await call('/api/connectors', bearer('tok-w'))).json()).connections, {});
  assert.deepEqual(Object.keys((await (await call('/api/connectors')).json()).connections), browser);

  // Connected while signed in: there on another device, and in runs there.
  const { custom } = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Acct Notes', url: `${base}/open-mcp` }, ...bearer('tok-w', { origin: APP, 'content-type': 'application/json' }) })).json();
  const done = await call(`/api/connectors/${custom.id}/connect`, { method: 'POST', body: {}, ...bearer('tok-w', { origin: APP, 'content-type': 'application/json' }) });
  assert.equal(done.status, 200);
  const other = await (await handle(new Request(`${APP}/api/connectors`, bearer('tok-w')), {})).json();
  assert.deepEqual(Object.keys(other.connections), [custom.id]);
  const { tools } = await agentTools(new Request(`${APP}/api/run`, bearer('tok-w')), {});
  assert.ok(tools.length > 0 && tools.every((t) => t.label.startsWith('Acct Notes')));

  // An expired token is refused instead of being shown the browser's record.
  assert.equal((await call('/api/connectors', bearer('expired'))).status, 401);
  assert.equal((await agentTools(new Request(`${APP}/api/run`, bearer('expired')), {})).tools.length, 0);
  useCidVerifier(null);
});

test('connector calls from a scheduled automation are audited as "automation"', async () => {
  const { actFor } = await import('../api/_internal.js');
  const { useCidVerifier } = await import('../api/_owner.js');
  useCidVerifier(async (t) => (t === 'tok-w' ? 'cid_w' : null));
  const internal = actFor(new Request(`${APP}/api/run`, { method: 'POST' }), 'cid:cid_w');
  const { tools, save } = await agentTools(internal, {});
  assert.ok(tools.length > 0);
  await tools[0].run({ query: 'x' }).catch(() => {});
  await save();
  const audit = await (await handle(new Request(`${APP}/api/connectors/audit`, { headers: { authorization: 'Bearer tok-w' } }), {})).json();
  assert.equal(audit.audit[0].via, 'automation');
  useCidVerifier(null);
});

test('a write tool named after an Object.prototype key is not switched on by default', async () => {
  const { allowed } = await import('../api/connectors.js');
  for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(allowed({ perms: {} }, { name, annotations: { readOnlyHint: false } }), false, name);
  }
  assert.equal(allowed({ perms: { create_note: true } }, { name: 'create_note', annotations: { readOnlyHint: false } }), true);
});

test('a malformed percent-encoded path is a 400, not a crash', async () => {
  const r = await call('/api/connectors/%E0%A4%A/connect', { method: 'POST', body: {} });
  assert.equal(r.status, 400);
});

test('a disconnect made while a tool call is in flight stays disconnected', async () => {
  const { connections } = await (await call('/api/connectors')).json();
  const id = Object.keys(connections).find((k) => connections[k].tools?.some((t) => t.name === 'search_notes'));
  assert.ok(id);
  rpc.slowDone = false;
  const pending = call(`/api/connectors/${id}/call`, { method: 'POST', body: { tool: 'search_notes', args: { q: 'slow' } } });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await call(`/api/connectors/${id}/disconnect`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await pending).status, 200);
  const after = await (await call('/api/connectors')).json();
  assert.equal(after.connections[id], undefined, 'the slow call did not bring the connection back');
});

test('OAuth fetches check every redirect hop, and POSTs never follow redirects', async () => {
  const { safeFetch } = await import('../api/_oauth.js');
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([String(url), init.redirect]);
    if (String(url).endsWith('/hop')) return new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/meta' } });
    if (String(url).endsWith('/token')) return new Response(null, { status: 307, headers: { location: 'https://example.org/steal' } });
    if (String(url).endsWith('/ok-hop')) return new Response(null, { status: 301, headers: { location: '/final' } });
    return new Response('{}', { status: 200 });
  };
  try {
    await assert.rejects(safeFetch('https://example.com/hop', {}, {}), /public|https/);
    await assert.rejects(safeFetch('https://example.com/token', { method: 'POST', body: 'client_secret=s' }, {}), /redirect/);
    assert.equal((await safeFetch('https://example.com/ok-hop', {}, {})).status, 200);
    assert.ok(seen.every(([, r]) => r === 'manual'));
    assert.ok(!seen.some(([u]) => u.includes('10.0.0.5') || u.includes('steal')), JSON.stringify(seen));
    assert.equal(seen.at(-1)[0], 'https://example.com/final');
  } finally { globalThis.fetch = real; }
});

test('parallel tool calls share one token refresh (rotating refresh tokens stay valid)', async () => {
  const { withToken } = await import('../api/connectors.js');
  const conn = { id: 'rot', auth: 'oauth', client: { client_id: 'cid-123', auth_method: 'none' }, oauth: { token_endpoint: `${base}/token` },
    tokens: { access_token: 'old', refresh_token: 'rot-0', expires_at: Date.now() - 1 } };
  const seen = await Promise.all([1, 2, 3].map(() => withToken({}, {}, conn, async (c) => c.tokens.access_token)));
  assert.deepEqual(refreshes, ['rot-0']);
  assert.deepEqual(seen, ['fresh-1', 'fresh-1', 'fresh-1']);
  assert.equal(conn.error, undefined);
  // Two calls whose token is rejected at once: one refresh, both retry with the new token.
  let n = 0;
  const rejectOld = async (c) => {
    if (c.tokens.access_token === 'fresh-1') { n++; await new Promise((r) => setTimeout(r, 5)); const e = new Error('401'); e.auth = true; throw e; }
    return c.tokens.access_token;
  };
  const again = await Promise.all([withToken({}, {}, conn, rejectOld), withToken({}, {}, conn, rejectOld)]);
  assert.equal(n, 2);
  assert.deepEqual(refreshes, ['rot-0', 'rot-1']);
  assert.deepEqual(again, ['fresh-2', 'fresh-2']);
  assert.equal(conn.error, undefined);
});

test('two runs holding the same rotating refresh token: the one that loses does not mark the connector expired', async () => {
  const { loadRecord, saveRecord } = await import('../api/_vault.js');
  const sid = 'r'.repeat(43);
  const entry = { id: 'custom_race', name: 'Race', url: `${base}/mcp`, kind: 'mcp' };
  const conn = { id: entry.id, name: entry.name, auth: 'oauth', connectedAt: 1, client: { client_id: 'cid-123', auth_method: 'none' }, oauth: { token_endpoint: `${base}/token` },
    tokens: { access_token: 'stale', refresh_token: 'rot-race' }, tools: [TOOLS[0]] };
  await saveRecord({}, sid, { custom: [entry], connections: { [entry.id]: conn } });
  const request = () => new Request(`${APP}/api/run`, { headers: { cookie: `scalvs_sid=${sid}` } });
  const first = await agentTools(request(), {});
  const second = await agentTools(request(), {});
  await first.tools[0].run({ q: 'a' }).catch(() => {});
  // Stored at once, not only when the whole run ends: the old refresh token is already used up.
  const rotated = (await loadRecord({}, sid)).connections[entry.id].tokens.refresh_token;
  assert.notEqual(rotated, 'rot-race');
  await second.tools[0].run({ q: 'b' }).catch(() => {});
  await second.save();
  await first.save();
  const stored = (await loadRecord({}, sid)).connections[entry.id];
  assert.equal(stored.tokens.refresh_token, rotated);
  assert.ok(!stored.error, stored.error);
});

test('a saved record that cannot be opened (wrong or missing master key) is reported and kept, never overwritten', async () => {
  const { kv, sha256 } = await import('../api/_vault.js');
  const sid = 'u'.repeat(43);
  const key = `sess:${await sha256(sid)}`;
  // Sealed under a key this environment does not have.
  const stored = Buffer.from('INF5 sealed under another master key').toString('base64url');
  await kv({}).put(key, stored);
  const headers = { cookie: `scalvs_sid=${sid}`, origin: APP, 'content-type': 'application/json' };

  for (const [method, path, body] of [
    ['GET', '/api/connectors'],
    ['DELETE', '/api/connectors/audit'],
    ['POST', '/api/connectors/custom', { name: 'New', url: `${base}/mcp` }],
  ]) {
    const res = await handle(new Request(`${APP}${path}`, { method, headers, body: body && JSON.stringify(body) }), {});
    assert.equal(res.status, 503, `${method} ${path}`);
    assert.match((await res.json()).error, /could not be read/i);
  }
  // An agent run cannot use (or save over) the connections either.
  await assert.rejects(agentTools(new Request(`${APP}/api/run`, { headers }), {}), /could not be read/i);
  assert.equal(await kv({}).get(key), stored, 'the sealed record is untouched');
});
