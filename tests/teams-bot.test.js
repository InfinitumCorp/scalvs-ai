// Microsoft Teams channel: Bot Framework JWT checked (key, issuer, audience, expiry, serviceurl),
// allowed tenants only, messages from people, each activity answered once in its conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'TEAMS_APP_ID', 'TEAMS_APP_PASSWORD', 'TEAMS_ALLOWED_TENANTS', 'TEAMS_APP_TENANT']) delete process.env[k];
const teams = await import('../api/teams-bot.js');

const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SERVICE = 'https://smba.trafficmanager.net/amer/';

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
const JWKS = { keys: [{ kty: 'RSA', kid: 'k1', n: pub.n, e: pub.e, endorsements: ['msteams', 'webchat'] }] };

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
async function sign(claims = {}, { key = pair.privateKey, kid = 'k1' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', typ: 'JWT', kid })}.${b64({ iss: teams.ISSUER, aud: APP, exp: now + 600, nbf: now - 10, serviceurl: SERVICE, ...claims })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString('base64url')}`;
}

function makeEnv(extra = {}) {
  const m = new Map();
  return {
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    TEAMS_APP_ID: APP, TEAMS_APP_PASSWORD: 'secret', TEAMS_ALLOWED_TENANTS: ` ${TENANT.toUpperCase()} , not-a-guid`,
    ...extra,
  };
}
function capture() {
  const sent = [];
  const calls = { jwks: 0, token: 0 };
  teams.useTeamsFetch(async (url, init = {}) => {
    if (url === teams.JWKS_URL) { calls.jwks++; return Response.json(JWKS); }
    if (url.startsWith('https://login.microsoftonline.com/')) {
      calls.token++;
      sent.tokenUrl = url;
      sent.tokenBody = String(init.body);
      return Response.json({ access_token: 'bot-token', expires_in: 3600 });
    }
    sent.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response('{}', { status: 201 });
  });
  sent.calls = calls;
  return sent;
}
const message = (id, text, extra = {}) => ({
  type: 'message', id, text, channelId: 'msteams', serviceUrl: SERVICE,
  from: { id: '29:user' }, recipient: { id: `28:${APP}`, name: 'SCALVS.ai' },
  conversation: { id: '19:conv@thread.v2' }, channelData: { tenant: { id: TENANT } }, ...extra,
});
async function send(env, activity, { token, ctx } = {}) {
  const headers = { 'content-type': 'application/json' };
  const t = token === undefined ? await sign() : token;
  if (t) headers.authorization = `Bearer ${t}`;
  return teams.POST(new Request('https://scalvs.test/api/teams/messages', { method: 'POST', headers, body: JSON.stringify(activity) }), env, ctx);
}

test('off without its secrets', async () => {
  capture();
  assert.equal((await send(makeEnv({ TEAMS_APP_PASSWORD: '' }), message('a1', 'hi'))).status, 404);
  assert.equal((await send(makeEnv({ TEAMS_APP_ID: '' }), message('a1', 'hi'))).status, 404);
});

test('missing, forged, foreign, expired or misdirected tokens are refused', async () => {
  const env = makeEnv();
  const sent = capture();
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await send(env, message('a1', 'hi'), { token: '' })).status, 401);
  assert.equal((await send(env, message('a1', 'hi'), { token: 'x.y.z' })).status, 401);
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({}, { key: other.privateKey }) })).status, 401, 'wrong key');
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({}, { kid: 'nope' }) })).status, 401, 'unknown kid');
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({ iss: 'https://evil.example' }) })).status, 401, 'issuer');
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({ aud: 'another-bot' }) })).status, 401, 'audience');
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({ exp: now - 3600 }) })).status, 401, 'expired');
  assert.equal((await send(env, message('a1', 'hi'), { token: await sign({ serviceurl: 'https://evil.example/' }) })).status, 401, 'serviceurl must match');
  assert.equal((await send(env, message('a1', 'hi', { serviceUrl: 'http://smba.trafficmanager.net/amer/' }), { token: await sign({ serviceurl: 'http://smba.trafficmanager.net/amer/' }) })).status, 401, 'https only');
  assert.equal((await send(env, message('a1', 'hi', { channelId: 'slack' }))).status, 401, 'key not endorsed for that channel');
  assert.equal(sent.length, 0);
});

test('a message in an allowed tenant is answered in its conversation, once', async () => {
  const env = makeEnv();
  let sent = capture();
  const waits = [];
  const res = await send(env, message('a2', '<at>SCALVS.ai</at> what&#39;s new?'), { ctx: { waitUntil: (p) => waits.push(p) } });
  assert.equal(res.status, 200);
  await Promise.all(waits);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://smba.trafficmanager.net/amer/v3/conversations/19%3Aconv%40thread.v2/activities/a2');
  assert.equal(sent[0].auth, 'Bearer bot-token');
  assert.equal(sent[0].body.type, 'message');
  assert.equal(sent[0].body.replyToId, 'a2');
  assert.equal(sent[0].body.textFormat, 'plain');
  assert.ok(sent[0].body.text.length > 0);
  assert.equal(sent.tokenUrl, 'https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token');
  assert.match(sent.tokenBody, /scope=https%3A%2F%2Fapi.botframework.com%2F.default/);
  sent = capture();
  await send(env, message('a2', '<at>SCALVS.ai</at> again'));
  assert.equal(sent.length, 0, 'a repeated activity id is ignored');
});

test('other tenants, other activity types and its own messages are ignored', async () => {
  const env = makeEnv();
  const sent = capture();
  assert.equal((await send(env, message('a3', 'hi', { channelData: { tenant: { id: 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee' } } }))).status, 200);
  assert.equal((await send(env, message('a4', 'hi', { type: 'conversationUpdate' }))).status, 200);
  assert.equal((await send(env, message('a5', 'hi', { from: { id: `28:${APP}` } }))).status, 200);
  assert.equal(sent.length, 0);
});

test('a single-tenant bot gets its token from its own tenant', async () => {
  const env = makeEnv({ TEAMS_APP_TENANT: TENANT });
  const sent = capture();
  await send(env, message('a6', 'hello'));
  assert.equal(sent.tokenUrl, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  await send(env, message('a7', 'hello again'));
  assert.equal(sent.calls.token, 1, 'the token is reused');
  assert.equal(sent.calls.jwks, 1, 'the keys are cached');
});

test('questionOf drops mentions and markup; long answers are cut', () => {
  assert.equal(teams.questionOf('<at>SCALVS.ai</at>&nbsp;<p>Plan <b>Q1</b> &amp; Q2</p>'), 'Plan Q1 & Q2');
  assert.equal(teams.questionOf('<at>SCALVS.ai</at>'), '');
  const long = teams.fitTeams('x'.repeat(30000));
  assert.ok(long.length <= 20000);
  assert.match(long, /cut short/);
});
