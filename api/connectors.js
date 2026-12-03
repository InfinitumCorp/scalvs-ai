// Connectors API (Worker routes /api/connectors/* and /api/oauth/callback).
//
//   GET    /api/connectors                          catalog, your connections, custom connectors
//   GET    /api/connectors/writes[?connector=<name>] {count, writes}     the write tools agents may call now: [{connector, tool}]
//   POST   /api/connectors/writes-off[?connector=<name>] {ok, switched}    switch off every write tool on every connected app, or one app's (read tools stay)
//   GET    /api/connectors/policy {policy, enforced}   the tool policy rules; POST {rules} saves them (validated; only deny is enforced)
//   POST   /api/connectors/custom                   {name, url}            add a custom MCP connector
//   DELETE /api/connectors/custom/:id                                     remove it (and its tokens)
//   GET    /api/connectors/audit[?connector=&writes=1&failed=1&via=&run=&since=&limit=]  agents' tool-call audit trail (filterable) / DELETE clears it (?connector= clears one connector)
//   GET    /api/connectors/audit/summary    {summary}  the trail counted per connector (calls, failed, writes, last call)
//   GET    /api/connectors/summary          {summary}  apps, tools, read/write tools on or off, apps with an error (counts only)
//   POST   /api/connectors/:id/connect              {token?}               connect; OAuth answers {redirect}
//   POST   /api/connectors/:id/disconnect                                 forget tokens
//   POST   /api/connectors/:id/refresh                                    re-read the tool list
//   POST   /api/connectors/:id/tools/:tool          {enabled}              allow/deny a tool for agents
//   POST   /api/connectors/:id/call                 {tool, args}           run a tool yourself (test)
//   GET    /api/oauth/callback?code&state                                 OAuth redirect target
//
// Tokens never reach the browser. See api/_vault.js for storage and api/_oauth.js for sign-in.
import { CATALOG, findConnector, isReadOnlyTool } from '../src/connectors.js';
import { evaluateToolPolicy, validateToolPolicy } from '../src/tool-policy.js';
import { cfg, checkUrl, loadRecord, putPending, randomId, readSession, saveRecord, sessionCookie, takePending } from './_vault.js';
import { AuthRequired, callTool, listTools } from './_mcp.js';
import { ownerOf } from './_owner.js';
import { actingFor, automationStillOn } from './_internal.js';
import { authorizeUrl, discover, exchangeCode, expiresSoon, pkce, refreshTokens, register, tokenSet } from './_oauth.js';
import { APPS, PROVIDER_APP, nativeTools, runNativeTool } from './_native.js';

const MAX_CUSTOM = 20;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});
const errText = (e) => String(e?.message || e || 'Something went wrong').slice(0, 300);

// ---------- helpers ----------
const entryFor = (record, id) => {
  const c = findConnector(id);
  if (c) return c;
  const custom = record.custom.find((x) => x.id === id);
  return custom ? { ...custom, kind: 'mcp', group: 'Custom', token: true, desc: custom.url } : null;
};
const appFor = (entry) => (entry.kind === 'native' ? PROVIDER_APP[entry.provider] : entry.app) || null;
const appClient = (env, app) => {
  const id = cfg(env, `${app}_CLIENT_ID`);
  return id ? { client_id: id, client_secret: cfg(env, `${app}_CLIENT_SECRET`) || null, auth_method: APPS[app].auth_method } : null;
};
const redirectUriFor = (request) => `${new URL(request.url).origin}/api/oauth/callback`;
const scopeFromChallenge = (www) => (String(www || '').match(/scope="([^"]+)"/) || [])[1];
const allowed = (conn, tool) => (tool.name in (conn.perms || {}) ? conn.perms[tool.name] : isReadOnlyTool(tool));

function publicConnection(conn) {
  return {
    id: conn.id, name: conn.name, auth: conn.auth, connectedAt: conn.connectedAt, error: conn.error || null,
    tools: (conn.tools || []).map((t) => ({ name: t.name, description: t.description, readOnly: isReadOnlyTool(t), enabled: allowed(conn, t), inputSchema: t.inputSchema })),
  };
}

async function fetchTools(entry, conn) {
  if (entry.kind === 'native') return nativeTools(entry);
  return listTools(entry.url, conn.tokens?.access_token ? { authorization: `Bearer ${conn.tokens.access_token}` } : {});
}

// Run fn(conn) with a fresh token, refreshing once on expiry or a 401. Mutates conn.
async function withToken(env, entry, conn, fn) {
  const refresh = async () => {
    if (conn.auth !== 'oauth') throw new Error('The token was rejected. Reconnect with a new token.');
    const app = conn.app ? APPS[conn.app] : null;
    const client = conn.app ? appClient(env, conn.app) : conn.client;
    if (!client) throw new Error('This connector is no longer configured on the server.');
    conn.tokens = await refreshTokens({ endpoint: app ? app.token : conn.oauth.token_endpoint, client, tokens: conn.tokens, resource: conn.oauth?.resource }, env);
  };
  try {
    if (conn.auth === 'oauth' && expiresSoon(conn.tokens)) await refresh();
    return await fn(conn);
  } catch (e) {
    if (!(e instanceof AuthRequired || e.auth)) throw e;
    try { await refresh(); } catch (r) { conn.error = 'Sign-in expired. Reconnect.'; throw r; }
    return fn(conn);
  }
}

async function saveConnection(env, sid, record, entry, conn) {
  conn.tools = await fetchTools(entry, conn);
  conn.connectedAt = Date.now();
  conn.error = null;
  conn.perms = record.connections[entry.id]?.perms || {};
  record.connections[entry.id] = conn;
  await saveRecord(env, sid, record);
  return publicConnection(conn);
}

// ---------- connect ----------
async function startOAuth(env, request, who, entry, { endpoint, tokenEndpoint, client, scope, resource, app, extra, scopeParam }) {
  const state = randomId(24);
  const { verifier, challenge } = await pkce();
  const redirectUri = redirectUriFor(request);
  await putPending(env, state, { sid: who.sid, owner: who.owner, id: entry.id, verifier, redirectUri, client: app ? null : client, app, tokenEndpoint, resource });
  const scopeKey = scopeParam || 'scope';
  const url = authorizeUrl({ endpoint, clientId: client.client_id, redirectUri, state, challenge, resource,
    scope: scopeKey === 'scope' ? scope : undefined, extra: { ...extra, ...(scopeKey !== 'scope' && scope ? { [scopeKey]: scope } : {}) } });
  return { redirect: url };
}

async function connect(env, request, who, record, entry, body) {
  if (entry.kind === 'builtin') return json({ error: 'Built-in products are switched on in the app.' }, 400);
  const app = appFor(entry);

  if (entry.kind === 'native') {
    const client = appClient(env, app);
    if (!client) return json({ error: `${entry.name} sign-in is not set up yet. Add ${app}_CLIENT_ID and ${app}_CLIENT_SECRET to the Worker (${APPS[app].console}).`, setup: true }, 400);
    const a = APPS[app];
    return json(await startOAuth(env, request, who, entry, { endpoint: a.authorize, tokenEndpoint: a.token, client, app, scope: a.scopes[entry.service], extra: a.extra, scopeParam: a.scopeParam }));
  }

  // Remote MCP server
  checkUrl(entry.url, env);
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (token) {
    if (token.length > 4000) return json({ error: 'That token is too long.' }, 400);
    try {
      return json({ connection: await saveConnection(env, who.owner, record, entry, { id: entry.id, name: entry.name, auth: 'token', tokens: { access_token: token } }) });
    } catch (e) {
      return json({ error: e instanceof AuthRequired ? 'The server rejected that token.' : errText(e) }, 400);
    }
  }

  let challenge;
  try {
    // Open servers need no sign-in at all.
    return json({ connection: await saveConnection(env, who.owner, record, entry, { id: entry.id, name: entry.name, auth: 'none' }) });
  } catch (e) {
    if (!(e instanceof AuthRequired)) return json({ error: `Could not reach ${entry.name}: ${errText(e)}` }, 502);
    challenge = e.wwwAuthenticate;
  }

  const client = app ? appClient(env, app) : null;
  if (client) {
    const a = APPS[app];
    return json(await startOAuth(env, request, who, entry, { endpoint: a.authorize, tokenEndpoint: a.token, client, app, scope: a.scopes[entry.id] || undefined, extra: a.extra }));
  }

  const meta = await discover(entry.url, challenge, env).catch(() => null);
  if (meta?.registration_endpoint) {
    let registered;
    try { registered = await register(meta, redirectUriFor(request), env); } catch (e) {
      if (entry.token) return json({ needsToken: true, help: entry.tokenHelp || 'This server needs an access token.' });
      return json({ error: errText(e) }, 502);
    }
    const scope = scopeFromChallenge(challenge) || (meta.scopes.length ? meta.scopes.join(' ') : undefined);
    return json(await startOAuth(env, request, who, entry, { endpoint: meta.authorization_endpoint, tokenEndpoint: meta.token_endpoint, client: registered, scope, resource: meta.resource }));
  }
  if (entry.token || entry.group === 'Custom') {
    return json({ needsToken: true, help: entry.tokenHelp || 'This server does not offer automatic sign-in. Paste an access token or API key for it.' });
  }
  if (app) return json({ error: `${entry.name} sign-in is not set up yet. Add ${app}_CLIENT_ID and ${app}_CLIENT_SECRET to the Worker (${APPS[app].console}).`, setup: true }, 400);
  return json({ error: `${entry.name} does not allow automatic app registration. Ask the vendor for an OAuth app, or add it as a custom connector with a token.` }, 502);
}

async function callback(env, request) {
  const url = new URL(request.url);
  const back = (q) => Response.redirect(`${url.origin}/#/connect?${new URLSearchParams(q)}`, 302);
  const state = url.searchParams.get('state');
  const pending = state ? await takePending(env, state) : null;
  if (!pending) return back({ connect_error: 'That sign-in link expired. Try again.' });
  const sid = readSession(request);
  if (!sid || sid !== pending.sid) return back({ connect_error: 'Sign-in was started in another browser. Try again here.' });
  const owner = pending.owner || sid; // the Cumulus ID it was started under, or this browser
  let record;
  try { record = await loadRecord(env, owner); } catch (e) {
    if (e?.code === 'UNREADABLE') return back({ connect_error: 'Your saved connections cannot be opened right now. Try again later.' });
    throw e;
  }
  const entry = entryFor(record, pending.id);
  if (!entry) return back({ connect_error: 'That connector no longer exists.' });
  if (url.searchParams.get('error')) return back({ connect_error: `${entry.name}: ${url.searchParams.get('error_description') || url.searchParams.get('error')}` });

  try {
    const client = pending.app ? appClient(env, pending.app) : pending.client;
    let data = await exchangeCode({ endpoint: pending.tokenEndpoint, client, code: url.searchParams.get('code'), verifier: pending.verifier, redirectUri: pending.redirectUri, resource: pending.resource }, env);
    if (pending.app && APPS[pending.app].readToken) data = APPS[pending.app].readToken(data);
    if (!data.access_token) throw new Error('No access token was returned');
    await saveConnection(env, owner, record, entry, {
      id: entry.id, name: entry.name, auth: 'oauth', app: pending.app || null, client: pending.app ? null : pending.client,
      oauth: { token_endpoint: pending.tokenEndpoint, resource: pending.resource || null }, tokens: tokenSet(data),
    });
    return back({ connected: entry.id });
  } catch (e) {
    return back({ connect_error: `${entry.name}: ${errText(e)}` });
  }
}

// ---------- router ----------
export async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/oauth/callback' && request.method === 'GET') return callback(env, request);

  // State-changing calls must come from this site (cookie-bound, CSRF-safe).
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused' }, 403);
    if (!origin && request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Cross-site request refused' }, 403);
  }

  let sid = readSession(request);
  const setCookie = {};
  if (!sid) { sid = randomId(32); setCookie['set-cookie'] = sessionCookie(sid, request); }
  const withCookie = (res) => { if (setCookie['set-cookie']) res.headers.append('set-cookie', setCookie['set-cookie']); return res; };
  // Signed in with Cumulus ID: the record belongs to the account (every device). The browser's own
  // signed-out connections are never moved in: on a shared computer they may be someone else's
  // tokens. An expired or revoked token is refused, not given the cookie's record.
  const who = await ownerOf(request, env, sid);
  if (!who.owner) return withCookie(json({ error: 'Your Cumulus ID sign-in expired. Sign in again.' }, 401));
  const owner = who.owner;

  const parts = url.pathname.replace(/\/$/, '').split('/').slice(3).map(decodeURIComponent); // after /api/connectors
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

  try {
    const record = await loadRecord(env, owner);

    if (!parts.length && request.method === 'GET') {
      return withCookie(json({
        catalog: CATALOG.map((c) => ({ ...c, ready: c.kind === 'native' || c.appOnly ? Boolean(appClient(env, appFor(c))) : true })),
        custom: record.custom,
        connections: Object.fromEntries(Object.values(record.connections).map((c) => [c.id, publicConnection(c)])),
      }));
    }

    // GET /api/connectors/audit/summary: the same trail counted per connector (calls, failed, writes, last call).
    if (parts[0] === 'audit' && parts[1] === 'summary' && parts.length === 2) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      return withCookie(json({ summary: summarizeAudit(Array.isArray(record.audit) ? record.audit : []) }));
    }

    // GET /api/connectors/audit: this visitor's tool-call audit trail. DELETE clears it.
    if (parts[0] === 'audit' && parts.length === 1) {
      if (request.method === 'GET') {
        // Optional filters: ?connector=<name, case-insensitive> &writes=1 &failed=1 &via=<run|browse|automation> &run=<run id> &since=<epoch ms> &limit=<1-200>
        let trail = Array.isArray(record.audit) ? record.audit : [];
        const connector = (url.searchParams.get('connector') || '').trim().toLowerCase();
        if (connector) trail = trail.filter((e) => String(e.connector || '').toLowerCase() === connector);
        if (url.searchParams.get('writes') === '1') trail = trail.filter((e) => e.write === true);
        if (url.searchParams.get('failed') === '1') trail = trail.filter((e) => e.ok === false);
        const via = (url.searchParams.get('via') || '').trim().toLowerCase();
        if (via) trail = trail.filter((e) => String(e.via || '').toLowerCase() === via);
        const runId = (url.searchParams.get('run') || '').trim();
        if (runId) trail = trail.filter((e) => e.runId === runId);
        // Only calls made at or after a time (epoch ms, as the entries' `at`); other values are ignored.
        const since = Number(url.searchParams.get('since') || '');
        if (Number.isFinite(since) && since > 0) trail = trail.filter((e) => e.at >= since);
        const limit = Number.parseInt(url.searchParams.get('limit') || '', 10);
        if (Number.isFinite(limit) && limit > 0) trail = trail.slice(0, Math.min(limit, AUDIT_MAX));
        return withCookie(json({ audit: trail }));
      }
      if (request.method === 'DELETE') {
        // ?connector=<name, case-insensitive> clears only that connector's entries; without it the whole trail goes.
        const trail = Array.isArray(record.audit) ? record.audit : [];
        const connector = (url.searchParams.get('connector') || '').trim().toLowerCase();
        const kept = connector ? trail.filter((e) => String(e.connector || '').toLowerCase() !== connector) : [];
        const removed = trail.length - kept.length;
        record.audit = kept;
        await saveRecord(env, owner, record);
        return withCookie(json({ ok: true, removed }));
      }
      return json({ error: 'Method not allowed' }, 405);
    }

    if (parts[0] === 'custom') {
      if (request.method === 'POST' && parts.length === 1) {
        const name = String(body.name || '').trim().slice(0, 40);
        if (!name) return json({ error: 'Give the connector a name.' }, 400);
        const target = checkUrl(String(body.url || '').trim(), env);
        if (record.custom.length >= MAX_CUSTOM) return json({ error: `Up to ${MAX_CUSTOM} custom connectors.` }, 400);
        const custom = { id: `c_${randomId(6)}`, name, url: target.toString() };
        record.custom.push(custom);
        await saveRecord(env, owner, record);
        return withCookie(json({ custom }, 201));
      }
      if (request.method === 'DELETE' && parts[1]) {
        record.custom = record.custom.filter((c) => c.id !== parts[1]);
        delete record.connections[parts[1]];
        await saveRecord(env, owner, record);
        return json({ ok: true });
      }
      // POST /api/connectors/custom/:id { name?, url? }: rename, or point at a new server. Changing the URL
      // drops the connection: its tokens were issued for the old server and must not be sent to the new one.
      if (request.method === 'POST' && parts.length === 2) {
        const current = record.custom.find((c) => c.id === parts[1]);
        if (!current) return json({ error: 'No such connector' }, 404);
        if (body.name !== undefined) {
          const name = String(body.name || '').trim().slice(0, 40);
          if (!name) return json({ error: 'Give the connector a name.' }, 400);
          current.name = name;
        }
        let disconnected = false;
        if (body.url !== undefined) {
          const target = checkUrl(String(body.url || '').trim(), env).toString();
          if (target !== current.url) {
            current.url = target;
            if (record.connections[current.id]) { delete record.connections[current.id]; disconnected = true; }
          }
        }
        await saveRecord(env, owner, record);
        return withCookie(json({ custom: current, disconnected }));
      }
    }

    // GET /api/connectors/policy: the person's per-tool rules (src/tool-policy.js). POST { rules } replaces
    // them after validation; a bad list gets 400 with the problems and saves nothing. Only `deny` is enforced
    // so far: an agent's write call that matches a deny rule is refused (see agentTools). allow and ask are
    // stored but change nothing until their default effects are decided.
    if (parts[0] === 'policy' && parts.length === 1) {
      if (request.method === 'GET') return withCookie(json({ policy: policyOf(record), enforced: ['deny'] }));
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
      if (Array.isArray(body.rules) && body.rules.length > MAX_POLICY_RULES) return withCookie(json({ error: `Up to ${MAX_POLICY_RULES} policy rules.` }, 400));
      const problems = validateToolPolicy(body.rules);
      if (problems.length) return withCookie(json({ error: 'Invalid tool policy', problems }, 400));
      // Keep only the known keys, so extra fields are not stored.
      record.policy = body.rules.map(({ effect, app, tool, mode }) => ({
        effect,
        ...(app !== undefined ? { app } : {}),
        ...(tool !== undefined ? { tool } : {}),
        ...(mode !== undefined ? { mode } : {}),
      }));
      await saveRecord(env, owner, record);
      return withCookie(json({ ok: true, policy: record.policy, enforced: ['deny'] }));
    }

    // GET /api/connectors/writes: the write tools that agents may call right now, so the person can see
    // what the writes-off switch would turn off before using it. ?connector=<name> (case-insensitive) keeps one app's.
    if (parts[0] === 'writes' && parts.length === 1) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const only = new URL(request.url).searchParams.get('connector')?.trim().toLowerCase();
      const writes = writesOn(record).filter((w) => !only || w.connector.toLowerCase() === only);
      return withCookie(json({ count: writes.length, writes }));
    }

    // GET /api/connectors/summary: counts only (apps, tools, read and write tools on or off, apps with an error),
    // so the person can see at a glance how much agents can change. No tool names, tokens or output.
    if (parts[0] === 'summary' && parts.length === 1) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      return withCookie(json({ summary: summarizeConnectors(record) }));
    }

    // POST /api/connectors/writes-off: switches off every write tool on every connected app, so agents
    // can't change anything until they are switched on again one by one. Read tools and connections stay.
    // ?connector=<name> (case-insensitive) switches off only that app's write tools.
    if (parts[0] === 'writes-off' && parts.length === 1) {
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
      const only = new URL(request.url).searchParams.get('connector')?.trim().toLowerCase();
      const writes = [];
      for (const conn of Object.values(record.connections)) {
        if (only && connectorLabel(record, conn).toLowerCase() !== only) continue;
        for (const t of conn.tools || []) {
          if (isReadOnlyTool(t) || !allowed(conn, t)) continue;
          conn.perms = { ...(conn.perms || {}), [t.name]: false };
          writes.push({ connector: connectorLabel(record, conn), tool: t.name });
        }
      }
      if (writes.length) await saveRecord(env, owner, record);
      writes.sort((a, b) => a.connector.localeCompare(b.connector) || a.tool.localeCompare(b.tool));
      // `writes` lists exactly what was switched off (same shape as GET /api/connectors/writes), so the
      // person can see what the switch changed without a second request.
      return withCookie(json({ ok: true, switched: writes.length, writes }));
    }

    const entry = parts[0] ? entryFor(record, parts[0]) : null;
    if (!entry) return json({ error: 'No such connector' }, 404);
    const action = parts[1];
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    if (action === 'connect') return withCookie(await connect(env, request, who, record, entry, body));

    const conn = record.connections[entry.id];
    if (action === 'disconnect') {
      delete record.connections[entry.id];
      await saveRecord(env, owner, record);
      return json({ ok: true });
    }
    if (!conn) return json({ error: `${entry.name} is not connected.` }, 409);

    if (action === 'refresh') {
      try {
        conn.tools = await withToken(env, entry, conn, (c) => fetchTools(entry, c));
        conn.error = null;
      } finally { await saveRecord(env, owner, record); }
      return json({ connection: publicConnection(conn) });
    }
    if (action === 'tools' && parts[2]) {
      if (!conn.tools.some((t) => t.name === parts[2])) return json({ error: 'No such tool' }, 404);
      conn.perms = { ...(conn.perms || {}), [parts[2]]: Boolean(body.enabled) };
      await saveRecord(env, owner, record);
      return json({ connection: publicConnection(conn) });
    }
    if (action === 'call') {
      const tool = conn.tools.find((t) => t.name === body.tool);
      if (!tool) return json({ error: 'No such tool' }, 404);
      // A deny rule in the person's tool policy also stops a write sent from the Connect screen's call button.
      if (!isReadOnlyTool(tool) && evaluateToolPolicy(policyOf(record), { app: conn.id, tool: tool.name, mode: 'write' }) === 'deny') {
        return json({ error: 'A deny rule in your tool policy blocks this tool, so nothing was changed.' }, 403);
      }
      const args = body.args && typeof body.args === 'object' ? body.args : {};
      try {
        const out = await withToken(env, entry, conn, (c) => runTool(entry, c, tool.name, args));
        return json({ ...out, text: out.text.slice(0, 20000) });
      } finally { await saveRecord(env, owner, record); }
    }
    return json({ error: 'Unknown action' }, 404);
  } catch (e) {
    if (e?.code === 'UNREADABLE') return withCookie(json({ error: 'Your saved connections cannot be opened right now, so nothing was changed. Try again later.' }, 503));
    return withCookie(json({ error: errText(e) }, 400));
  }
}

// The name a connection is listed under: a custom connector's current name (renames don't touch the
// connection's copy), otherwise the name it was connected with.
const connectorLabel = (record, conn) => {
  const custom = (record?.custom || []).find((c) => c.id === conn.id);
  return custom?.name || conn.name || conn.id;
};

// The person's tool policy rules (an array; empty until they save some). Records from before the policy existed have none.
const MAX_POLICY_RULES = 100;
const policyOf = (record) => (Array.isArray(record?.policy) ? record.policy : []);

// A write tool that a deny rule in the person's tool policy blocks (agent runs and the Connect screen's call).
const writeDenied = (record, conn, tool) =>
  evaluateToolPolicy(policyOf(record), { app: conn.id, tool: tool.name, mode: 'write' }) === 'deny';

// The write tools currently switched on and not denied by policy, across every connection: [{ connector, tool }],
// by connector name then tool name. Read tools are not listed (they are never switched off by writes-off).
// A write blocked by a deny rule cannot be called, so it is not listed (it is counted as writesDenied instead).
export function writesOn(record) {
  const out = [];
  for (const conn of Object.values(record?.connections || {})) {
    for (const t of conn.tools || []) {
      if (isReadOnlyTool(t) || !allowed(conn, t) || writeDenied(record, conn, t)) continue;
      out.push({ connector: connectorLabel(record, conn), tool: t.name });
    }
  }
  return out.sort((a, b) => a.connector.localeCompare(b.connector) || a.tool.localeCompare(b.tool));
}

// Counts for one visitor's connections (no tool names, tokens or output): how many apps are connected,
// how many tools they expose, how many read and write tools agents may call, how many write tools are
// switched off, how many switched-on write tools a deny rule blocks, and how many apps report an error.
export function summarizeConnectors(record) {
  const conns = Object.values(record?.connections || {});
  let tools = 0, readsOn = 0, writesOff = 0, writesDenied = 0;
  for (const conn of conns) {
    for (const t of conn.tools || []) {
      tools++;
      if (isReadOnlyTool(t)) { if (allowed(conn, t)) readsOn++; continue; }
      if (!allowed(conn, t)) writesOff++;
      else if (writeDenied(record, conn, t)) writesDenied++;
    }
  }
  const writes = writesOn(record).length;
  return {
    apps: conns.length,
    tools,
    readsOn,
    writesOn: writes,
    writesOff,
    writesDenied,
    errors: conns.filter((c) => Boolean(c.error)).length,
  };
}

// The person's own connection data for the account export: each app with its tools (name, read or
// write, on or off) and each custom connector's name and URL. Built field by field, so tokens, client
// secrets and OAuth details are never copied out.
export function exportConnections(record) {
  const apps = Object.values(record?.connections || {}).map((conn) => ({
    id: conn.id,
    name: conn.name,
    auth: conn.auth,
    connectedAt: conn.connectedAt,
    error: conn.error || null,
    tools: (conn.tools || []).map((t) => ({ name: t.name, description: t.description || '', readOnly: isReadOnlyTool(t), enabled: allowed(conn, t) })),
  }));
  const custom = (record?.custom || []).map((c) => ({ id: c.id, name: c.name, url: c.url }));
  return { apps, custom };
}

// The person's tool policy rules for the account export, built field by field (only the rule's own keys).
export function exportPolicy(record) {
  return policyOf(record).map(({ effect, app, tool, mode }) => ({ effect, app, tool, mode }));
}

function runTool(entry, conn, name, args) {
  if (entry.kind === 'native') return runNativeTool(entry, conn.tokens.access_token, name, args);
  return callTool(entry.url, conn.tokens?.access_token ? { authorization: `Bearer ${conn.tokens.access_token}` } : {}, name, args);
}

// ---------- for agent runs (api/run.js) ----------
// Audit trail (as in OpenBot): every connector tool call an agent makes, newest first, kept with the
// visitor's sealed record. Which tool, on which connector, whether it can write, whether it worked and
// what started it; never the arguments or the output, which can hold private data.
export const AUDIT_MAX = 200;
// Counts an audit trail per connector: { total, failed, writes, connectors: [{ connector, calls, failed, writes, lastAt }] },
// busiest connector first. Only counts; no arguments or output are in the trail to begin with.
export function summarizeAudit(trail) {
  const by = new Map();
  let failed = 0;
  let writes = 0;
  for (const e of trail) {
    const name = String(e?.connector || 'Unknown');
    const row = by.get(name) || { connector: name, calls: 0, failed: 0, writes: 0, lastAt: 0 };
    row.calls++;
    if (e?.ok === false) { row.failed++; failed++; }
    if (e?.write === true) { row.writes++; writes++; }
    if (Number.isFinite(e?.at) && e.at > row.lastAt) row.lastAt = e.at;
    by.set(name, row);
  }
  const connectors = [...by.values()].sort((a, b) => b.calls - a.calls || a.connector.localeCompare(b.connector));
  return { total: trail.length, failed, writes, connectors };
}
export function audit(record, entry, now = Date.now()) {
  record.audit = [{ at: now, ...entry }, ...(Array.isArray(record.audit) ? record.audit : [])].slice(0, AUDIT_MAX);
}

// The tools this visitor allowed for agents, ready to hand to a model.
// Returns { tools: [{name, description, inputSchema, label, run(args)}], save() }.
export async function agentTools(request, env, limit = 40, { source = 'run' } = {}) {
  const { owner } = await ownerOf(request, env);
  if (!owner) return { tools: [], save: async () => {} };
  if (actingFor(request)) source = 'automation'; // a scheduled run: nobody was watching
  const record = await loadRecord(env, owner);
  let dirty = false;
  const tools = [];
  const added = []; // audit entries from this run, newest first
  const runId = crypto.randomUUID(); // one id per agent run, so its calls can be grouped in the audit trail
  const startedWith = new Map(Object.values(record.connections).map((c) => [c.id, { connectedAt: c.connectedAt, tokens: JSON.stringify(c.tokens), error: c.error }]));
  for (const conn of Object.values(record.connections)) {
    const entry = entryFor(record, conn.id);
    if (!entry || conn.error) continue;
    for (const t of conn.tools || []) {
      if (!allowed(conn, t) || tools.length >= limit) continue;
      const safe = `${conn.id}_${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      tools.push({
        name: safe, label: `${entry.name} · ${t.name}`,
        description: `[${entry.name}] ${t.description || t.name}`.slice(0, 1000),
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        async run(args) {
          dirty = true;
          let ok = false;
          try {
            // The run may have started before the person switched a write tool off (or disconnected the app),
            // or before a pause-all switched off the automation that is running. Check them as they are now,
            // so the switch takes effect on calls still to come.
            if (!isReadOnlyTool(t)) {
              // An unreadable record counts as "not switched on": the write is refused, never run.
              const fresh = await loadRecord(env, owner).catch((e) => { if (e?.code === 'UNREADABLE') return null; throw e; });
              const current = fresh?.connections[conn.id];
              if (!current || !allowed(current, t)) return 'Error: this tool was switched off or disconnected while the run was working, so nothing was changed.';
              // A deny rule in the person's tool policy refuses the write; allow and ask do not change this check.
              if (evaluateToolPolicy(policyOf(fresh), { app: conn.id, tool: t.name, mode: 'write' }) === 'deny') return 'Error: a deny rule in the tool policy blocks this tool, so nothing was changed.';
              if (!(await automationStillOn(request))) return 'Error: this automation was switched off or deleted while the run was working, so nothing was changed.';
            }
            const out = await withToken(env, entry, conn, (c) => runTool(entry, c, t.name, args));
            ok = !out.isError;
            return (out.isError ? `Error: ${out.text}` : out.text).slice(0, 8000) || '(no output)';
          } finally {
            const at = Date.now();
            added.unshift({ at, connector: entry.name, tool: t.name, write: !isReadOnlyTool(t), ok, via: source, runId });
          }
        },
      });
    }
  }
  // Save only what this run changed (refreshed tokens, a sign-in error, audit entries) onto the
  // record as it is now: permission changes, disconnects or a cleared audit trail made while the
  // run was working are kept, not overwritten with the copy loaded when it started.
  const save = async () => {
    if (!dirty) return;
    const fresh = await loadRecord(env, owner);
    for (const [id, was] of startedWith) {
      const mine = record.connections[id];
      const now = fresh.connections[id];
      if (!mine || !now || now.connectedAt !== was.connectedAt) continue; // disconnected or reconnected meanwhile
      if (JSON.stringify(mine.tokens) !== was.tokens) now.tokens = mine.tokens;
      if (mine.error !== was.error) now.error = mine.error;
    }
    if (added.length) fresh.audit = [...added, ...(Array.isArray(fresh.audit) ? fresh.audit : [])].slice(0, AUDIT_MAX);
    await saveRecord(env, owner, fresh);
  };
  return { tools, save };
}
