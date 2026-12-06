import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScalvsAgentHandler, createCidVerifier, gatewayEnv } from '../api/scalvs-agent.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('verifier rejects empty, missing and oversized tokens without calling the issuer', async () => {
  let calls = 0;
  const v = createCidVerifier({ fetch: async () => { calls++; return json({ cid: 'x' }); } });
  assert.equal(await v(undefined), null);
  assert.equal(await v(''), null);
  assert.equal(await v('a'.repeat(8001)), null);
  assert.equal(calls, 0);
  assert.equal(await v('a'.repeat(8000)), 'x');
  assert.equal(calls, 1);
});

test('verifier returns null when the issuer fails, throws, or answers without a usable cid', async () => {
  const cases = [
    async () => { throw new Error('network down'); },
    async () => json({ cid: 'x' }, 500),
    async () => new Response('not json'),
    async () => json(null),
    async () => json({}),
    async () => json({ cid: '' }),
    async () => json({ cid: 42 }),
  ];
  for (const fetch of cases) assert.equal(await createCidVerifier({ fetch })('tok'), null);
});

test('verifier does not cache failures and sends the bearer token to the default issuer', async () => {
  const seen = [];
  let ok = false;
  const v = createCidVerifier({
    fetch: async (url, init) => {
      seen.push([url, init.headers.authorization, init.headers.accept]);
      return ok ? json({ cid: 'cid_9' }) : json({}, 401);
    },
  });
  assert.equal(await v('t'), null);
  ok = true;
  assert.equal(await v('t'), 'cid_9');
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], ['https://id.cumuluscloud.app/api/id/userinfo', 'Bearer t', 'application/json']);
});

test('verifier cache expires after the TTL', async () => {
  let calls = 0;
  const v = createCidVerifier({ fetch: async () => { calls++; return json({ cid: 'c' }); } });
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    await v('t'); await v('t');
    assert.equal(calls, 1);
    now += 61_000;
    await v('t');
    assert.equal(calls, 2);
  } finally {
    Date.now = realNow;
  }
});

test('verifier cache is flushed once it grows past 500 entries', async () => {
  let calls = 0;
  const v = createCidVerifier({ fetch: async () => { calls++; return json({ cid: 'c' }); } });
  for (let i = 0; i < 502; i++) await v(`t${i}`);
  assert.equal(calls, 502);
  await v('t501'); // cached after the flush
  assert.equal(calls, 502);
  await v('t0'); // evicted by the flush
  assert.equal(calls, 503);
});

test('gatewayEnv prefers the gateway pair and normalises the OPENCLAW_URL form', () => {
  assert.deepEqual(gatewayEnv({}), { OPENCLAW_GATEWAY_URL: undefined, OPENCLAW_GATEWAY_TOKEN: undefined, OPENCLAW_AGENT: undefined });
  assert.equal(gatewayEnv({ OPENCLAW_URL: 'https://c.test/v1///' }).OPENCLAW_GATEWAY_URL, 'https://c.test');
  assert.equal(gatewayEnv({ OPENCLAW_URL: 'https://c.test/base' }).OPENCLAW_GATEWAY_URL, 'https://c.test/base');
  assert.equal(gatewayEnv({ OPENCLAW_GATEWAY_TOKEN: 'a', OPENCLAW_TOKEN: 'b' }).OPENCLAW_GATEWAY_TOKEN, 'a');
  assert.equal(gatewayEnv({ OPENCLAW_TOKEN: 'b' }).OPENCLAW_GATEWAY_TOKEN, 'b');
  assert.equal(gatewayEnv({ OPENCLAW_AGENT: 'openclaw/x' }).OPENCLAW_AGENT, 'openclaw/x');
});

test('handler only treats "Bearer <token>" as credentials and 404s unknown paths', async () => {
  const tokens = [];
  const verify = async (t) => { tokens.push(t); return null; };
  const env = { OPENCLAW_GATEWAY_URL: 'https://claw.test', OPENCLAW_GATEWAY_TOKEN: 'tok' };
  const handle = createScalvsAgentHandler({ env, verify });
  const req = (headers) => new Request('https://scalvs.app/api/openclaw', { headers });
  assert.equal((await handle(req({ authorization: 'Basic abc' }))).status, 401);
  assert.deepEqual(tokens, []);
  assert.equal((await handle(req({ authorization: 'bearer   spaced  ' }))).status, 401);
  assert.deepEqual(tokens, ['spaced']);
  const other = await handle(new Request('https://scalvs.app/api/other', { headers: { authorization: 'Bearer z' } }));
  assert.equal(other.status, 404);
  assert.deepEqual(await other.json(), { error: 'not found' });
});
