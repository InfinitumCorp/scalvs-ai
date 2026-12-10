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
