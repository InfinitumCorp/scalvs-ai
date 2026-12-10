// api/_oauth.js: answers from a connector's OAuth server are read only up to a limit.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { exchangeCode, register } from '../api/_oauth.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

let pulled = 0;
const endless = (prefix) => new Response(new ReadableStream({
  start(c) { c.enqueue(new TextEncoder().encode(prefix)); },
  pull(c) { pulled++; if (pulled > 5000) { c.close(); return; } c.enqueue(new Uint8Array(64 * 1024).fill(32)); },
}), { status: 200, headers: { 'content-type': 'application/json' } });

test('an endless token answer is not downloaded whole', async () => {
  pulled = 0;
  globalThis.fetch = async () => endless('{"access_token":"a"');
  const out = await exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, code: 'x', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {}).catch(() => null);
  assert.equal(out?.access_token, undefined);
  assert.ok(pulled < 10, `pulled ${pulled} chunks`);
});

test('an endless registration answer is not downloaded whole', async () => {
  pulled = 0;
  globalThis.fetch = async () => endless('{"client_id":"c"');
  await assert.rejects(register({ registration_endpoint: 'https://auth.example/register', auth_methods: ['none'] }, 'https://scalvs.test/cb', {}));
  assert.ok(pulled < 10, `pulled ${pulled} chunks`);
});

test('a token endpoint answering JSON null is a sign-in failure, not a TypeError', async () => {
  globalThis.fetch = async () => new Response('null', { status: 400 });
  await assert.rejects(
    exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, code: 'x', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {}),
    /Sign-in failed/,
  );
});

// Metadata and token answers are the connector's own JSON: odd field types must not crash the
// connect request or store a token that is not text.
import { discover, refreshTokens, tokenSet } from '../api/_oauth.js';

test('discover keeps only text lists: scopes_supported as a string no longer breaks scopes.join', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('oauth-protected-resource')) return Response.json({ resource: { x: 1 }, authorization_servers: [42, 'https://auth.example'], scopes_supported: 'read write' });
    if (u.startsWith('https://auth.example/.well-known/oauth-authorization-server')) {
      return Response.json({ authorization_endpoint: 'https://auth.example/authorize', token_endpoint: 'https://auth.example/token', registration_endpoint: { bad: 1 }, token_endpoint_auth_methods_supported: { none: true }, scopes_supported: ['a', 7, 'b'] });
    }
    return new Response('', { status: 404 });
  };
  const meta = await discover('https://mcp.example/mcp', '', {});
  assert.equal(meta.authorization_endpoint, 'https://auth.example/authorize');
  assert.deepEqual(meta.scopes, ['a', 'b']);
  assert.deepEqual(meta.auth_methods, ['client_secret_basic']);
  assert.equal(meta.registration_endpoint, null);
  assert.equal(meta.resource, 'https://mcp.example/mcp');
});

test('discover skips a server whose endpoints are not text', async () => {
  globalThis.fetch = async () => Response.json({ authorization_endpoint: ['https://a.example/x'], token_endpoint: 'https://a.example/t' });
  assert.equal(await discover('https://mcp.example/mcp', '', {}), null);
});

test('tokenSet: non-text tokens are dropped, a non-numeric or negative expires_in means no known expiry', () => {
  assert.equal(tokenSet({ access_token: 123 }).access_token, null);
  assert.equal(tokenSet({ access_token: 'a', expires_in: 'soon' }).expires_at, null);
  assert.equal(tokenSet({ access_token: 'a', expires_in: -5 }).expires_at, null);
  assert.ok(tokenSet({ access_token: 'a', expires_in: '3600' }).expires_at > Date.now());
  assert.equal(tokenSet({ access_token: 'a', refresh_token: { r: 1 } }, { refresh_token: 'old' }).refresh_token, 'old');
});

test('a refresh answer without an access token is a sign-in failure, not a connection with no token', async () => {
  globalThis.fetch = async () => Response.json({ token_type: 'bearer', expires_in: 3600 });
  await assert.rejects(
    refreshTokens({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, tokens: { refresh_token: 'r' } }, {}),
    /Reconnect/,
  );
});

test('an error_description that is not text reads as the error code, not [object Object]', async () => {
  globalThis.fetch = async () => Response.json({ error: 'invalid_grant', error_description: { en: 'x' } }, { status: 400 });
  await assert.rejects(
    exchangeCode({ endpoint: 'https://auth.example/token', client: { client_id: 'c' }, code: 'x', verifier: 'v', redirectUri: 'https://scalvs.test/cb' }, {}),
    /Sign-in failed: invalid_grant$/,
  );
});
