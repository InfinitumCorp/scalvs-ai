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
  // Filters: by connector (case-insensitive), reads/writes only, and a limit.
  const filtered = async (q) => (await (await call(`/api/connectors/audit${q}`)).json()).audit;
  assert.ok(trail.length >= 1);
  const byName = await filtered('?connector=mock%20notes');
  assert.ok(byName.length >= 1 && byName.every((e) => e.connector === 'Mock Notes'));
  assert.deepEqual(await filtered('?connector=no-such-connector'), []);
  assert.ok((await filtered('?writes=1')).every((e) => e.write === true));
  // Failed calls only: ?failed=1 keeps entries whose call did not succeed (ok === false).
  const failedRows = await filtered('?failed=1');
  assert.ok(failedRows.every((e) => e.ok === false));
  assert.equal(failedRows.length, trail.filter((e) => e.ok === false).length);
  // Filter by origin: run, browse or automation (case-insensitive); an unknown origin matches nothing.
  assert.ok(trail.every((e) => ['run', 'browse', 'automation'].includes(e.via)));
  for (const via of ['run', 'browse', 'automation']) {
    const rows = await filtered(`?via=${via.toUpperCase()}`);
    assert.ok(rows.every((e) => e.via === via));
    assert.equal(rows.length, trail.filter((e) => e.via === via).length);
  }
  assert.deepEqual(await filtered('?via=no-such-origin'), []);
  // Filter by run: each agent run has its own id; calls from one run are grouped under it.
  assert.ok(trail.every((e) => typeof e.runId === 'string' && e.runId.length > 0));
  const runOf = trail[0].runId;
  const oneRun = await filtered(`?run=${encodeURIComponent(runOf)}`);
  assert.ok(oneRun.length >= 1 && oneRun.every((e) => e.runId === runOf));
  assert.equal(oneRun.length, trail.filter((e) => e.runId === runOf).length);
  assert.deepEqual(await filtered('?run=no-such-run'), []);
  // Since a time: keeps calls at or after it (epoch ms); a future time matches nothing; junk is ignored.
  const oldest = trail[trail.length - 1].at;
  assert.equal((await filtered(`?since=${oldest}`)).length, trail.length);
  assert.ok((await filtered(`?since=${oldest + 1}`)).every((e) => e.at > oldest));
  assert.deepEqual(await filtered(`?since=${Date.now() + 60e3}`), []);
  assert.equal((await filtered('?since=yesterday')).length, trail.length);
  assert.equal((await filtered('?since=')).length, trail.length);
  assert.equal((await filtered('?limit=1')).length, 1);
  assert.equal((await filtered('?limit=0')).length, trail.length);
  // Summary: the trail counted per connector (calls, failed, writes, last call), busiest first.
  const { summary } = await (await call('/api/connectors/audit/summary')).json();
  assert.equal(summary.total, trail.length);
  assert.equal(summary.failed, trail.filter((e) => e.ok === false).length);
  assert.equal(summary.writes, trail.filter((e) => e.write === true).length);
  const mock = summary.connectors.find((c) => c.connector === 'Mock Notes');
  assert.equal(mock.calls, trail.filter((e) => e.connector === 'Mock Notes').length);
  assert.equal(mock.lastAt, Math.max(...trail.filter((e) => e.connector === 'Mock Notes').map((e) => e.at)));
  assert.equal(summary.connectors.reduce((n, c) => n + c.calls, 0), trail.length);
  for (let i = 1; i < summary.connectors.length; i++) assert.ok(summary.connectors[i - 1].calls >= summary.connectors[i].calls);
  const { summarizeAudit } = await import('../api/connectors.js');
  assert.deepEqual(summarizeAudit([]), { total: 0, failed: 0, writes: 0, connectors: [] });
  assert.deepEqual(summarizeAudit([
    { connector: 'B', at: 5, ok: false, write: true },
    { connector: 'A', at: 9, ok: true, write: false },
    { connector: 'B', at: 7, ok: true, write: false },
  ]), { total: 3, failed: 1, writes: 1, connectors: [
    { connector: 'B', calls: 2, failed: 1, writes: 1, lastAt: 7 },
    { connector: 'A', calls: 1, failed: 0, writes: 0, lastAt: 9 },
  ] });
  assert.equal((await call('/api/connectors/audit/summary', { method: 'POST' })).status, 405);
  // Clear one connector's entries (case-insensitive); others stay. An unknown name removes nothing.
  const none = await (await call('/api/connectors/audit?connector=no-such-connector', { method: 'DELETE' })).json();
  assert.deepEqual(none, { ok: true, removed: 0 });
  assert.equal((await filtered('')).length, trail.length);
  const mockCount = trail.filter((e) => e.connector === 'Mock Notes').length;
  const cleared = await (await call('/api/connectors/audit?connector=mock%20NOTES', { method: 'DELETE' })).json();
  assert.deepEqual(cleared, { ok: true, removed: mockCount });
  const left = await filtered('');
  assert.equal(left.length, trail.length - mockCount);
  assert.ok(left.every((e) => e.connector !== 'Mock Notes'));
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

test('a browse run that fails midway still saves the audit entries of the calls it made', async () => {
  const before = (await (await call('/api/connectors/audit')).json()).audit.length;
  let round = 0;
  const env = { AI: { async run(_model, input) {
    round += 1;
    if (round === 1) return { tool_calls: [{ name: input.tools[0].function.name, arguments: { q: 'browse' } }] };
    throw new Error('provider fell over after the tool ran');
  } } };
  const res = await runPost(new Request(`${APP}/api/run`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ task: 'Look it up', agent: { name: 'Atlas' }, mode: 'browse' }) }), env);
  assert.equal(res.status, 502);
  const { audit: trail } = await (await call('/api/connectors/audit')).json();
  assert.equal(trail.length, before + 1);
  assert.equal(trail[0].tool, 'search_notes');
  assert.equal(trail[0].ok, true);
});

test('writes-off switches every write tool off across connected apps, leaving reads on', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Off Switch', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  const labels = async () => (await agentTools(req('/api/run'), {})).tools.map((t) => t.label);
  assert.ok((await labels()).includes('Off Switch · create_note'));

  // POST only; cross-site refused like the other writes.
  assert.equal((await call('/api/connectors/writes-off')).status, 405);
  assert.equal((await call('/api/connectors/writes-off', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403);

  const done = await (await call('/api/connectors/writes-off', { method: 'POST', body: {} })).json();
  assert.equal(done.ok, true);
  assert.ok(done.switched >= 1, 'create_note on Off Switch was on');
  assert.equal(done.writes.length, done.switched, 'the list matches the count');
  assert.ok(done.writes.some((w) => w.connector === 'Off Switch' && w.tool === 'create_note'));
  const now = await labels();
  assert.ok(!now.some((l) => l.endsWith('create_note')));
  assert.ok(now.some((l) => l.endsWith('search_notes')), 'read tools stay on');
  // Connections are kept; with nothing left to switch off, a second call changes nothing.
  const after = await (await call('/api/connectors')).json();
  assert.ok(after.connections[id]);
  assert.deepEqual(await (await call('/api/connectors/writes-off', { method: 'POST', body: {} })).json(), { ok: true, switched: 0, writes: [] });
});

test('writes-off?connector= switches off one app\'s write tools and leaves the other app\'s on', async () => {
  const scoped = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Scope Off', url: `${base}/open-mcp` } })).json();
  const keep = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Scope Keep', url: `${base}/open-mcp` } })).json();
  for (const id of [scoped.custom.id, keep.custom.id]) {
    await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
    await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  }
  const labels = async () => (await agentTools(req('/api/run'), {})).tools.map((t) => t.label);
  assert.ok((await labels()).includes('Scope Off · create_note'));
  assert.ok((await labels()).includes('Scope Keep · create_note'));

  // Scoped switch: the named app is switched off (name is case-insensitive), the other is not touched.
  const one = await (await call('/api/connectors/writes-off?connector=SCOPE%20off', { method: 'POST', body: {} })).json();
  assert.deepEqual(one, { ok: true, switched: 1, writes: [{ connector: 'Scope Off', tool: 'create_note' }] });
  const now = await labels();
  assert.ok(!now.includes('Scope Off · create_note'));
  assert.ok(now.includes('Scope Keep · create_note'), 'other app still writes');
  assert.ok(now.includes('Scope Off · search_notes'), 'reads on the scoped app stay on');

  // Unknown app: nothing switched off, nothing else changes.
  assert.deepEqual(await (await call('/api/connectors/writes-off?connector=no-such-app', { method: 'POST', body: {} })).json(), { ok: true, switched: 0, writes: [] });
  assert.ok((await labels()).includes('Scope Keep · create_note'));

  // The unscoped switch still turns off the rest.
  assert.ok((await (await call('/api/connectors/writes-off', { method: 'POST', body: {} })).json()).switched >= 1);
  assert.ok(!(await labels()).includes('Scope Keep · create_note'));
});

test('GET /api/connectors/writes lists the write tools agents may call now, read tools excluded', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Write List', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  const list = async () => (await call('/api/connectors/writes')).json();

  // GET only.
  assert.equal((await call('/api/connectors/writes', { method: 'POST', body: {} })).status, 405);
  const on = await list();
  assert.ok(on.writes.some((w) => w.connector === 'Write List' && w.tool === 'create_note'));
  assert.ok(!on.writes.some((w) => w.connector === 'Write List' && w.tool === 'search_notes'), 'read tools are not listed');
  assert.equal(on.count, on.writes.length);

  // ?connector= keeps one app's write tools (case-insensitive); an unknown app gives an empty list.
  const one = await (await call('/api/connectors/writes?connector=WRITE%20list')).json();
  assert.ok(one.writes.length > 0 && one.writes.every((w) => w.connector === 'Write List'));
  assert.equal(one.count, one.writes.length);
  assert.deepEqual(await (await call('/api/connectors/writes?connector=no-such-app')).json(), { count: 0, writes: [] });

  // After the writes-off switch, that tool is no longer listed.
  await call('/api/connectors/writes-off', { method: 'POST', body: {} });
  const off = await list();
  assert.ok(!off.writes.some((w) => w.connector === 'Write List'));
  assert.equal(off.count, off.writes.length);
});

test('GET /api/connectors/summary counts apps, tools and write tools on or off (counts only)', async () => {
  const { summarizeConnectors } = await import('../api/connectors.js');
  const summary = async () => (await (await call('/api/connectors/summary')).json()).summary;

  // GET only.
  assert.equal((await call('/api/connectors/summary', { method: 'POST', body: {} })).status, 405);

  // The write count agrees with the write-tools list; read tools are never counted as writes.
  const before = await summary();
  const writes = await (await call('/api/connectors/writes')).json();
  assert.equal(before.writesOn, writes.count);
  assert.ok(before.apps >= 1 && before.tools >= before.readsOn + before.writesOn + before.writesOff);
  assert.equal(typeof before.errors, 'number');
  assert.ok(!JSON.stringify(before).includes('create_note'), 'no tool names in the summary');

  // After writes-off: no write tool on, and every write tool that was on is now counted as off.
  await call('/api/connectors/writes-off', { method: 'POST', body: {} });
  const after = await summary();
  assert.equal(after.writesOn, 0);
  assert.equal(after.writesOff, before.writesOn + before.writesOff);
  assert.equal(after.readsOn, before.readsOn, 'read tools are left alone');
  assert.equal(after.tools, before.tools);

  // Pure helper: an empty record counts as zero.
  assert.deepEqual(summarizeConnectors(null), { apps: 0, tools: 0, readsOn: 0, writesOn: 0, writesOff: 0, writesDenied: 0, errors: 0 });
});

test('a write blocked by a deny rule is not listed as on, and is counted as denied', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Denied Count', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  const listed = async () => (await (await call(`/api/connectors/writes?connector=${encodeURIComponent('Denied Count')}`)).json());
  const summary = async () => (await (await call('/api/connectors/summary')).json()).summary;

  // Switched on, no deny rule: listed as on.
  assert.deepEqual(await listed(), { count: 1, writes: [{ connector: 'Denied Count', tool: 'create_note' }] });
  const before = await summary();
  assert.ok(before.writesOn >= 1);

  // A deny rule blocks the write: it drops off the list and the summary counts it as denied, not on.
  await call('/api/connectors/policy', { method: 'POST', body: { rules: [{ effect: 'deny', app: id, tool: 'create_*', mode: 'write' }] } });
  assert.deepEqual(await listed(), { count: 0, writes: [] });
  const denied = await summary();
  assert.equal(denied.writesOn, before.writesOn - 1);
  assert.equal(denied.writesDenied, before.writesDenied + 1);
  assert.equal(denied.writesOff, before.writesOff, 'a deny rule is not counted as a switch-off');
  assert.equal(denied.readsOn, before.readsOn, 'read tools are unaffected');

  // Clearing the rule puts it back on the list.
  await call('/api/connectors/policy', { method: 'POST', body: { rules: [] } });
  assert.equal((await listed()).count, 1);
  assert.equal((await summary()).writesDenied, before.writesDenied);
});

test('a write tool switched off during a run is not called by that run', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Mid Run', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  const started = await agentTools(req('/api/run'), {});
  const write = started.tools.find((t) => t.label === 'Mid Run · create_note');
  assert.ok(write);
  const before = calls.length;
  // The person switches writes off while the run is still going.
  await call('/api/connectors/writes-off', { method: 'POST', body: {} });
  const refused = await write.run({ text: 'after the switch' });
  assert.match(refused, /switched off or disconnected/);
  assert.equal(calls.length, before, 'the write never reached the server');
  // Reads in the same run keep working.
  const read = started.tools.find((t) => t.label === 'Mid Run · search_notes');
  assert.match(await read.run({ q: 'still on' }), /found: still on/);
  await started.save();
});

test('pause-all reaches a scheduled run in progress: its writes stop once the automation is off', async () => {
  const { actFor } = await import('../api/_internal.js');
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Pause Run', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  let on = true;
  let checkFails = false;
  const internal = actFor(req('/api/run'), null, { stillOn: async () => { if (checkFails) throw new Error('kv down'); return on; } });
  const started = await agentTools(internal, {});
  const write = started.tools.find((t) => t.label === 'Pause Run · create_note');
  const read = started.tools.find((t) => t.label === 'Pause Run · search_notes');
  assert.ok(write && read);

  // Still switched on: the write goes through.
  let before = calls.length;
  await write.run({ text: 'while on' });
  assert.equal(calls.length, before + 1, 'a write is allowed while its automation is on');

  // pause-all switches the automation off while the run is still going: the next write is refused.
  on = false;
  before = calls.length;
  assert.match(await write.run({ text: 'after pause' }), /switched off or deleted/);
  assert.equal(calls.length, before, 'no write reached the server after the automation was switched off');
  assert.match(await read.run({ q: 'reads go on' }), /found: reads go on/, 'reads still work');

  // A check that errors counts as off (fails closed).
  on = true;
  checkFails = true;
  before = calls.length; // re-read: the read above also reached the server
  assert.match(await write.run({ text: 'check broke' }), /switched off or deleted/);
  assert.equal(calls.length, before, 'nothing reached the server when the check failed');
  await started.save();
});

test('POST /api/connectors/custom/:id renames a connector; a new URL drops its connection (tokens stay with the old server)', async () => {
  const added = (await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Edit Me', url: `${base}/open-mcp` } })).json()).custom;
  const id = added.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  const connected = async () => Boolean((await (await call('/api/connectors')).json()).connections[id]);
  assert.equal(await connected(), true);

  // cross-site refused like the other connector writes.
  assert.equal((await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { name: 'x' }, headers: { origin: 'https://evil.example' } })).status, 403);

  // rename: name changes, connection kept
  const renamed = await (await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { name: '  Renamed  ' } })).json();
  assert.equal(renamed.custom.name, 'Renamed');
  assert.equal(renamed.disconnected, false);
  assert.equal(await connected(), true);

  // same URL written again: nothing is dropped
  const same = await (await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { url: `${base}/open-mcp` } })).json();
  assert.equal(same.disconnected, false);
  assert.equal(await connected(), true);

  // a new URL: the old connection (and its tokens) are dropped, the id stays
  const moved = await (await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { url: `${base}/mcp` } })).json();
  assert.equal(moved.disconnected, true);
  assert.equal(moved.custom.url, `${base}/mcp`);
  assert.equal(moved.custom.id, id);
  assert.equal(await connected(), false);

  // refusals change nothing
  assert.equal((await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { name: '   ' } })).status, 400);
  assert.equal((await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { url: 'http://example.com/mcp' } })).status, 400);
  assert.equal((await call('/api/connectors/custom/c_missing', { method: 'POST', body: { name: 'x' } })).status, 404);
  const listed = (await (await call('/api/connectors')).json()).custom.find((c) => c.id === id);
  assert.deepEqual([listed.name, listed.url], ['Renamed', `${base}/mcp`]);
});

test('a renamed connected custom connector keeps its write tools under the new name (writes list and per-app switch)', async () => {
  const added = (await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Before Rename', url: `${base}/open-mcp` } })).json()).custom;
  const id = added.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  assert.equal((await (await call('/api/connectors/writes?connector=before%20rename')).json()).count, 1);

  await call(`/api/connectors/custom/${id}`, { method: 'POST', body: { name: 'After Rename' } });
  // The list, and the per-app switch, use the connector's current name (not the name it had when connected).
  const listed = await (await call('/api/connectors/writes?connector=after%20rename')).json();
  assert.deepEqual(listed.writes, [{ connector: 'After Rename', tool: 'create_note' }]);
  assert.deepEqual(await (await call('/api/connectors/writes?connector=before%20rename')).json(), { count: 0, writes: [] });
  assert.deepEqual(await (await call('/api/connectors/writes-off?connector=after%20rename', { method: 'POST', body: {} })).json(), { ok: true, switched: 1, writes: [{ connector: 'After Rename', tool: 'create_note' }] });
  assert.equal((await (await call('/api/connectors/writes?connector=after%20rename')).json()).count, 0);
});

test('tool policy: POST /api/connectors/policy stores validated rules; a deny rule refuses an agent write, reads still work', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Policy App', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  assert.deepEqual(await (await call('/api/connectors/policy')).json(), { policy: [], enforced: ['deny'] });
  assert.equal((await call('/api/connectors/policy', { method: 'DELETE' })).status, 405);
  assert.equal((await call('/api/connectors/policy', { method: 'POST', body: { rules: 'nope' } })).status, 400);
  const bad = await call('/api/connectors/policy', { method: 'POST', body: { rules: [{ effect: 'maybe' }] } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).problems[0], /expected allow, ask or deny/);
  const tooMany = Array.from({ length: 101 }, () => ({ effect: 'allow' }));
  assert.equal((await call('/api/connectors/policy', { method: 'POST', body: { rules: tooMany } })).status, 400);
  // Unknown keys are dropped; the saved list is what GET returns.
  const ok = await call('/api/connectors/policy', { method: 'POST', body: { rules: [{ effect: 'deny', app: id, tool: 'create_*', mode: 'write', extra: 1 }] } });
  assert.equal(ok.status, 200);
  const saved = [{ effect: 'deny', app: id, tool: 'create_*', mode: 'write' }];
  assert.deepEqual((await ok.json()).policy, saved);
  assert.deepEqual((await (await call('/api/connectors/policy')).json()).policy, saved);
  // The deny rule refuses the agent's write before it reaches the server; the read in the same run works.
  const started = await agentTools(req('/api/run'), {});
  const write = started.tools.find((t) => t.label === 'Policy App · create_note');
  const before = calls.length;
  assert.match(await write.run({ text: 'blocked' }), /deny rule/);
  assert.equal(calls.length, before, 'the denied write never reached the server');
  assert.match(await started.tools.find((t) => t.label === 'Policy App · search_notes').run({ q: 'still on' }), /found: still on/);
  await started.save();
  // Clearing the rules lifts the block.
  await call('/api/connectors/policy', { method: 'POST', body: { rules: [] } });
  const again = await agentTools(req('/api/run'), {});
  const beforeAllowed = calls.length;
  await again.tools.find((t) => t.label === 'Policy App · create_note').run({ text: 'allowed now' });
  assert.equal(calls.length, beforeAllowed + 1, 'with no deny rule the write goes through');
  await again.save();
});

test('tool policy: a deny rule also stops a write sent from the Connect screen (POST /call); reads still go through', async () => {
  const added = await (await call('/api/connectors/custom', { method: 'POST', body: { name: 'Direct App', url: `${base}/open-mcp` } })).json();
  const id = added.custom.id;
  await call(`/api/connectors/${id}/connect`, { method: 'POST', body: {} });
  await call(`/api/connectors/${id}/tools/create_note`, { method: 'POST', body: { enabled: true } });
  await call('/api/connectors/policy', { method: 'POST', body: { rules: [{ effect: 'deny', app: id, tool: 'create_*', mode: 'write' }] } });
  const before = calls.length;
  const denied = await call(`/api/connectors/${id}/call`, { method: 'POST', body: { tool: 'create_note', args: { text: 'direct' } } });
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error, /deny rule/);
  assert.equal(calls.length, before, 'the denied direct write never reached the server');
  const read = await (await call(`/api/connectors/${id}/call`, { method: 'POST', body: { tool: 'search_notes', args: { q: 'direct read' } } })).json();
  assert.equal(read.text, 'found: direct read');
  // Clearing the rule lets the direct write through again.
  await call('/api/connectors/policy', { method: 'POST', body: { rules: [] } });
  const beforeAllowed = calls.length;
  const allowed = await call(`/api/connectors/${id}/call`, { method: 'POST', body: { tool: 'create_note', args: { text: 'direct again' } } });
  assert.equal(allowed.status, 200);
  assert.equal(calls.length, beforeAllowed + 1, 'with no deny rule the direct write goes through');
});
