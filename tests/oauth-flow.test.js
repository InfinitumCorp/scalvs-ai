// api/_oauth.js: authorize URL, token requests, refresh and discovery rules.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeUrl, discover, exchangeCode, expiresSoon, pkce, refreshTokens, register, safeFetch, tokenSet } from '../api/_oauth.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const base = { endpoint: 'https://auth.example/authorize', clientId: 'cid', redirectUri: 'https://scalvs.test/cb', state: 'st', challenge: 'ch' };

test('authorizeUrl sets PKCE S256, state, scope and resource', () => {
  const u = new URL(authorizeUrl({ ...base, scope: 'read write', resource: 'https://mcp.example/mcp' }));
  const p = Object.fromEntries(u.searchParams);
  assert.deepEqual(p, { response_type: 'code', client_id: 'cid', redirect_uri: 'https://scalvs.test/cb', state: 'st', code_challenge: 'ch', code_challenge_method: 'S256', scope: 'read write', resource: 'https://mcp.example/mcp' });
});

test('authorizeUrl extras cannot replace state, PKCE, client or redirect', () => {
  const u = new URL(authorizeUrl({ ...base, extra: { access_type: 'offline', state: 'evil', code_challenge_method: 'plain', code_challenge: 'x', client_id: 'other', redirect_uri: 'https://evil.example/', response_type: 'token' } }));
  const p = Object.fromEntries(u.searchParams);
  assert.equal(p.access_type, 'offline');
  assert.equal(p.state, 'st');
  assert.equal(p.code_challenge, 'ch');
  assert.equal(p.code_challenge_method, 'S256');
  assert.equal(p.client_id, 'cid');
  assert.equal(p.redirect_uri, 'https://scalvs.test/cb');
  assert.equal(p.response_type, 'code');
});

test('pkce gives a verifier and a different challenge', async () => {
  const { verifier, challenge } = await pkce();
  assert.ok(verifier.length >= 43);
  assert.ok(challenge && challenge !== verifier);
});

test('tokenSet keeps the old refresh token and ignores a bad expires_in', () => {
  const now = Date.now();
  const t = tokenSet({ access_token: 'a', expires_in: 3600 }, { refresh_token: 'r0', scope: 's0' });
  assert.equal(t.refresh_token, 'r0');
  assert.equal(t.scope, 's0');
  assert.ok(t.expires_at >= now + 3599000 && t.expires_at <= Date.now() + 3600000);
  for (const bad of ['soon', -5, 0, null, '', Infinity, {}]) {
    assert.equal(tokenSet({ access_token: 'a', expires_in: bad }).expires_at, null, `expires_in ${String(bad)}`);
  }
  assert.ok(tokenSet({ access_token: 'a', expires_in: '120' }).expires_at > now);
});

test('expiresSoon is true within a minute of expiry only', () => {
  assert.equal(expiresSoon(null), false);
  assert.equal(expiresSoon({ expires_at: null }), false);
  assert.equal(expiresSoon({ expires_at: Date.now() + 30000 }), true);
  assert.equal(expiresSoon({ expires_at: Date.now() + 600000 }), false);
});

test('token requests use basic auth only for client_secret_basic, else form fields', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push(init); return json({ access_token: 'a' }); };
  await exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c:1', client_secret: 's', auth_method: 'client_secret_basic' }, code: 'k', verifier: 'v', redirectUri: 'https://scalvs.test/cb', resource: 'https://mcp.example/mcp' }, {});
  await exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c', client_secret: 's', auth_method: 'client_secret_post' }, code: 'k', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {});
  assert.equal(seen[0].headers.authorization, `Basic ${btoa('c%3A1:s')}`);
  assert.equal(seen[0].body.get('client_secret'), null);
  assert.equal(seen[0].body.get('resource'), 'https://mcp.example/mcp');
  assert.equal(seen[0].body.get('code_verifier'), 'v');
  assert.equal(seen[0].redirect, 'manual');
  assert.equal(seen[1].headers.authorization, undefined);
  assert.equal(seen[1].body.get('client_id'), 'c');
  assert.equal(seen[1].body.get('client_secret'), 's');
});

test('token errors surface the provider description; form-encoded answers parse', async () => {
  globalThis.fetch = async () => json({ error: 'invalid_grant', error_description: 'Code used' }, 400);
  await assert.rejects(exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, code: 'k', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {}), /Code used/);
  globalThis.fetch = async () => new Response('access_token=f&token_type=bearer', { status: 200 });
  const d = await exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, code: 'k', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {});
  assert.equal(d.access_token, 'f');
});

test('a token POST never follows a redirect (the secret and code would be resent)', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 307, headers: { location: 'https://evil.example/steal' } }); };
  await assert.rejects(exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c', client_secret: 's' }, code: 'k', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {}), /redirect/);
  assert.equal(calls, 1);
});

test('GET redirects are followed at most 3 hops', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 302, headers: { location: `/hop${calls}` } }); };
  await assert.rejects(safeFetch('https://auth.example/start', {}, {}), /redirect/);
  assert.equal(calls, 4);
});

test('refresh needs a refresh token, keeps it when not rotated, and refuses an answer without a token', async () => {
  const args = { endpoint: 'https://auth.example/token', client: { client_id: 'c' }, resource: 'https://mcp.example/mcp' };
  await assert.rejects(refreshTokens({ ...args, tokens: { access_token: 'old' } }, {}), /Reconnect/);
  let body;
  globalThis.fetch = async (url, init) => { body = init.body; return json({ access_token: 'new', expires_in: 60 }); };
  const t = await refreshTokens({ ...args, tokens: { access_token: 'old', refresh_token: 'r' } }, {});
  assert.equal(t.access_token, 'new');
  assert.equal(t.refresh_token, 'r');
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('resource'), 'https://mcp.example/mcp');
  globalThis.fetch = async () => json({ token_type: 'bearer' });
  await assert.rejects(refreshTokens({ ...args, tokens: { access_token: 'old', refresh_token: 'r' } }, {}), /no access token/);
});

test('register asks for a public client when the server allows it, else client_secret_post', async () => {
  let sent;
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return json({ client_id: 'new', client_secret: 'sec' }, 201); };
  const meta = { registration_endpoint: 'https://auth.example/register', auth_methods: ['none', 'client_secret_basic'] };
  const pub = await register(meta, 'https://scalvs.test/cb', {});
  assert.equal(sent.token_endpoint_auth_method, 'none');
  assert.deepEqual(sent.redirect_uris, ['https://scalvs.test/cb']);
  assert.equal(pub.auth_method, 'none');
  const conf = await register({ ...meta, auth_methods: ['client_secret_basic'] }, 'https://scalvs.test/cb', {});
  assert.equal(sent.token_endpoint_auth_method, 'client_secret_post');
  assert.equal(conf.client_secret, 'sec');
  globalThis.fetch = async () => json({}, 201);
  await assert.rejects(register(meta, 'https://scalvs.test/cb', {}), /client id/);
  globalThis.fetch = async () => json({ error: 'nope' }, 400);
  await assert.rejects(register(meta, 'https://scalvs.test/cb', {}), /refused app registration \(400\)/);
});

test('discover follows the resource_metadata hint and the authorization server metadata', async () => {
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    if (url === 'https://mcp.example/meta') return json({ resource: 'https://mcp.example/mcp', authorization_servers: ['https://login.example/tenant'], scopes_supported: ['tools'] });
    if (url === 'https://login.example/.well-known/oauth-authorization-server/tenant') return json({ authorization_endpoint: 'https://login.example/a', token_endpoint: 'https://login.example/t', registration_endpoint: 'https://login.example/r', token_endpoint_auth_methods_supported: ['none'] });
    return json({}, 404);
  };
  const m = await discover('https://mcp.example/mcp', 'Bearer resource_metadata="https://mcp.example/meta"', {});
  assert.equal(asked[0], 'https://mcp.example/meta');
  assert.deepEqual(m, { resource: 'https://mcp.example/mcp', authorization_endpoint: 'https://login.example/a', token_endpoint: 'https://login.example/t', registration_endpoint: 'https://login.example/r', scopes: ['tools'], auth_methods: ['none'] });
});

test('discover returns null when no authorization server has both endpoints', async () => {
  globalThis.fetch = async (url) => (url.includes('oauth-authorization-server') ? json({ authorization_endpoint: 'https://mcp.example/a' }) : json({}, 404));
  assert.equal(await discover('https://mcp.example/mcp', '', {}), null);
});
