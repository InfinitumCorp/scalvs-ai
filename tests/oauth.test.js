import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, register, pkce, authorizeUrl, exchangeCode, refreshTokens, tokenSet, expiresSoon } from '../api/_oauth.js';
import { sha256 } from '../api/_vault.js';

const env = {};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return handler(String(url), init); };
  try { await fn(calls); } finally { globalThis.fetch = real; }
}

test('discover follows protected-resource metadata to the authorization server', async () => {
  await withFetch((url) => {
    if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource/v1') {
      return json({ resource: 'https://mcp.example.com/v1', authorization_servers: ['https://auth.example.com'], scopes_supported: ['read'] });
    }
    if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
      return json({ authorization_endpoint: 'https://auth.example.com/a', token_endpoint: 'https://auth.example.com/t', registration_endpoint: 'https://auth.example.com/r' });
    }
    return new Response('nope', { status: 404 });
  }, async () => {
    const meta = await discover('https://mcp.example.com/v1/', null, env);
    assert.equal(meta.resource, 'https://mcp.example.com/v1');
    assert.equal(meta.token_endpoint, 'https://auth.example.com/t');
    assert.deepEqual(meta.scopes, ['read']);
    assert.deepEqual(meta.auth_methods, ['client_secret_basic']);
  });
});

test('discover uses the WWW-Authenticate hint and returns null with no server metadata', async () => {
  await withFetch((url) => new Response('no', { status: 404 }), async (calls) => {
    assert.equal(await discover('https://mcp.example.com/mcp', 'Bearer resource_metadata="https://mcp.example.com/hint"', env), null);
    assert.equal(calls[0].url, 'https://mcp.example.com/hint');
  });
});

test('discover refuses private authorization endpoints', async () => {
  await withFetch((url) => url.includes('openid') || url.includes('oauth-authorization-server')
    ? json({ authorization_endpoint: 'https://10.0.0.1/a', token_endpoint: 'https://10.0.0.1/t' })
    : new Response('', { status: 404 }), async () => {
    await assert.rejects(discover('https://mcp.example.com/mcp', null, env), /not a public server/);
  });
});

test('register prefers a public client when allowed and fails on refusal', async () => {
  const meta = { registration_endpoint: 'https://auth.example.com/r', auth_methods: ['none', 'client_secret_post'] };
  await withFetch(() => json({ client_id: 'cid' }), async (calls) => {
    const c = await register(meta, 'https://scalvs.ai/cb', env);
    assert.deepEqual(c, { client_id: 'cid', client_secret: null, auth_method: 'none' });
    assert.equal(JSON.parse(calls[0].init.body).token_endpoint_auth_method, 'none');
  });
  await withFetch(() => json({}, 400), async () => {
    await assert.rejects(register(meta, 'https://scalvs.ai/cb', env), /refused app registration \(400\)/);
  });
  await withFetch(() => json({}), async () => {
    await assert.rejects(register(meta, 'https://scalvs.ai/cb', env), /did not return a client id/);
  });
});

test('pkce challenge is the S256 of the verifier', async () => {
  const { verifier, challenge } = await pkce();
  assert.equal(challenge, await sha256(verifier));
});

test('authorizeUrl carries PKCE, state, scope and resource', () => {
  const u = new URL(authorizeUrl({ endpoint: 'https://a.example.com/auth', clientId: 'c', redirectUri: 'https://scalvs.ai/cb', state: 's', challenge: 'ch', scope: 'read', resource: 'https://m.example.com' }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('state'), 's');
  assert.equal(u.searchParams.get('scope'), 'read');
  assert.equal(u.searchParams.get('resource'), 'https://m.example.com');
  const bare = new URL(authorizeUrl({ endpoint: 'https://a.example.com/auth', clientId: 'c', redirectUri: 'r', state: 's', challenge: 'ch' }));
  assert.equal(bare.searchParams.has('scope'), false);
});

test('token exchange uses basic auth or body credentials and surfaces errors', async () => {
  await withFetch(() => json({ access_token: 'a', expires_in: 3600 }), async (calls) => {
    const data = await exchangeCode({ endpoint: 'https://a.example.com/t', client: { client_id: 'c', client_secret: 's', auth_method: 'client_secret_basic' }, code: 'k', verifier: 'v', redirectUri: 'r', resource: 'res' }, env);
    assert.equal(data.access_token, 'a');
    assert.equal(calls[0].init.headers.authorization, `Basic ${btoa('c:s')}`);
    assert.equal(calls[0].init.body.get('code_verifier'), 'v');
    assert.equal(calls[0].init.body.get('resource'), 'res');
    assert.equal(calls[0].init.body.has('client_id'), false);
  });
  await withFetch(() => json({ access_token: 'a' }), async (calls) => {
    await exchangeCode({ endpoint: 'https://a.example.com/t', client: { client_id: 'c', client_secret: 's', auth_method: 'client_secret_post' }, code: 'k', verifier: 'v', redirectUri: 'r' }, env);
    assert.equal(calls[0].init.body.get('client_id'), 'c');
    assert.equal(calls[0].init.body.get('client_secret'), 's');
  });
  await withFetch(() => json({ error: 'invalid_grant', error_description: 'bad code' }, 400), async () => {
    await assert.rejects(exchangeCode({ endpoint: 'https://a.example.com/t', client: { client_id: 'c' }, code: 'k', verifier: 'v', redirectUri: 'r' }, env), /Sign-in failed: bad code/);
  });
});

test('refresh keeps the old refresh token when the server omits one', async () => {
  await withFetch(() => json({ access_token: 'new', expires_in: 60 }), async () => {
    const t = await refreshTokens({ endpoint: 'https://a.example.com/t', client: { client_id: 'c' }, tokens: { refresh_token: 'old', scope: 'read' } }, env);
    assert.equal(t.access_token, 'new');
    assert.equal(t.refresh_token, 'old');
    assert.equal(t.scope, 'read');
  });
  await assert.rejects(refreshTokens({ endpoint: 'https://a.example.com/t', client: {}, tokens: {} }, env), /Reconnect/);
});

test('tokenSet and expiresSoon', () => {
  assert.equal(tokenSet({ access_token: 'a' }).expires_at, null);
  assert.equal(expiresSoon({ expires_at: Date.now() + 10_000 }), true);
  assert.equal(expiresSoon({ expires_at: Date.now() + 600_000 }), false);
  assert.equal(expiresSoon({}), false);
});
