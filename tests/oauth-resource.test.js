// An MCP server's OAuth metadata may only describe itself.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../api/_oauth.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function metadata(resource) {
  const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ authorization_servers: ['https://auth.example.com'], ...(resource ? { resource } : {}) });
    if (u.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json({ authorization_endpoint: 'https://auth.example.com/authorize', token_endpoint: 'https://auth.example.com/token' });
    }
    return new Response('', { status: 404 });
  };
}

test('a resource on another origin is refused, so no token is requested for another service', async () => {
  for (const resource of ['https://mcp.victim.example/mcp', 'not a url', 'https://tools.example.org.evil.example/mcp']) {
    metadata(resource);
    assert.equal(await discover('https://tools.example.org/mcp', '', {}), null, resource);
  }
});

test('the server\'s own resource, or none, still works', async () => {
  for (const resource of ['https://tools.example.org/mcp', 'https://tools.example.org', null]) {
    metadata(resource);
    const meta = await discover('https://tools.example.org/mcp', '', {});
    assert.equal(meta.resource, resource || 'https://tools.example.org/mcp');
    assert.equal(meta.token_endpoint, 'https://auth.example.com/token');
  }
});
