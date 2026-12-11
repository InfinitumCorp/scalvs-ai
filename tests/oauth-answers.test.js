// Odd but harmless answers from a connector's sign-in server must not break the connection.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { discover, refreshTokens, tokenSet } from '../api/_oauth.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

test('scopes_supported that is not a list of names is ignored', async () => {
  for (const [given, want] of [['read write', []], [{ a: 1 }, []], [['read', 5, '', 'a b', 'write'], ['read', 'write']]]) {
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ authorization_servers: ['https://auth.example.com'], scopes_supported: given });
      if (u.pathname.startsWith('/.well-known/oauth-authorization-server')) return json({ authorization_endpoint: 'https://auth.example.com/authorize', token_endpoint: 'https://auth.example.com/token' });
      return new Response('', { status: 404 });
    };
    const meta = await discover('https://tools.example.org/mcp', '', {});
    assert.deepEqual(meta.scopes, want);
  }
});

const client = { client_id: 'c', client_secret: null, auth_method: 'none' };
const tokens = { access_token: 'old', refresh_token: 'r1', expires_at: 1, scope: null };

test('a refresh answer without an access token fails instead of storing an empty token', async () => {
  for (const body of [{}, { token_type: 'bearer' }, { access_token: 42 }]) {
    globalThis.fetch = async () => json(body);
    await assert.rejects(refreshTokens({ endpoint: 'https://auth.example.com/token', client, tokens }, {}), /no access token/);
  }
});

test('a refresh answer is reshaped like the first sign-in (Slack user token)', async () => {
  globalThis.fetch = async () => json({ ok: true, authed_user: { access_token: 'xoxp-new', refresh_token: 'r2', expires_in: 3600 } });
  const read = (d) => ({ ...d, access_token: d.authed_user?.access_token || d.access_token, refresh_token: d.authed_user?.refresh_token || d.refresh_token, expires_in: d.authed_user?.expires_in || d.expires_in });
  const next = await refreshTokens({ endpoint: 'https://auth.example.com/token', client, tokens, read }, {});
  assert.equal(next.access_token, 'xoxp-new');
  assert.equal(next.refresh_token, 'r2');
  assert.ok(next.expires_at > Date.now());
});

test('a non-numeric expires_in means no known expiry, not NaN', () => {
  assert.equal(tokenSet({ access_token: 'a', expires_in: 'soon' }).expires_at, null);
  assert.equal(tokenSet({ access_token: 'a', expires_in: -5 }).expires_at, null);
});
