// Discord channel: Ed25519-signed interactions only, allowed servers only, /ask deferred then answered once.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'DISCORD_PUBLIC_KEY', 'DISCORD_ALLOWED_GUILDS']) delete process.env[k];
const discord = await import('../api/discord-bot.js');

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const PUB = hex(await crypto.subtle.exportKey('raw', pair.publicKey));
const GUILD = '111111111111111111';
const APP = '222222222222222222';
const TOKEN = 'aW50ZXJhY3Rpb246dG9rZW4tZm9yLXRlc3Rz';

function makeEnv(extra = {}) {
  const m = new Map();
  return {
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    DISCORD_PUBLIC_KEY: PUB, DISCORD_ALLOWED_GUILDS: `${GUILD}, 333333333333333333`,
    ...extra,
  };
}
async function send(env, body, { key = pair.privateKey, ts = Math.floor(Date.now() / 1000), ctx, sig } = {}) {
  const raw = JSON.stringify(body);
  const s = sig ?? hex(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(String(ts) + raw)));
  const headers = { 'content-type': 'application/json', 'x-signature-timestamp': String(ts), 'x-signature-ed25519': s };
  return discord.POST(new Request('https://scalvs.test/api/discord/interactions', { method: 'POST', headers, body: raw }), env, ctx);
}
const ask = (id, question, extra = {}) => ({
  type: 2, id, application_id: APP, token: TOKEN, guild_id: GUILD,
  data: { name: 'ask', options: question == null ? [] : [{ name: 'question', type: 3, value: question }] }, ...extra,
});
function capture() {
  const sent = [];
  discord.useDiscordFetch(async (url, init) => { sent.push({ url, method: init.method, body: JSON.parse(init.body) }); return new Response('{}'); });
  return sent;
}

test('off without its public key; bad, old, foreign or missing signatures get 401', async () => {
  capture();
  assert.equal((await send(makeEnv({ DISCORD_PUBLIC_KEY: '' }), { type: 1 })).status, 404);
  assert.equal((await send(makeEnv(), { type: 1 }, { key: other.privateKey })).status, 401);
  assert.equal((await send(makeEnv(), { type: 1 }, { ts: Math.floor(Date.now() / 1000) - 600 })).status, 401);
  assert.equal((await send(makeEnv(), { type: 1 }, { sig: 'zz' })).status, 401);
  const res = await discord.POST(new Request('https://scalvs.test/api/discord/interactions', { method: 'POST', body: '{"type":1}' }), makeEnv());
  assert.equal(res.status, 401);
});

test('PING answers PONG', async () => {
  const res = await send(makeEnv(), { type: 1 });
  assert.deepEqual(await res.json(), { type: 1 });
});

test('/ask in an allowed server is deferred, then answered once without pings', async () => {
  const env = makeEnv();
  let sent = capture();
  const waits = [];
  const res = await send(env, ask('9001', 'what is new?'), { ctx: { waitUntil: (p) => waits.push(p) } });
  assert.deepEqual(await res.json(), { type: 5 });
  await Promise.all(waits);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `https://discord.com/api/v10/webhooks/${APP}/${TOKEN}/messages/@original`);
  assert.equal(sent[0].method, 'PATCH');
  assert.ok(sent[0].body.content.length > 0 && sent[0].body.content.length <= 2000);
  assert.deepEqual(sent[0].body.allowed_mentions, { parse: [] });
  sent = capture();
  await send(env, ask('9001', 'what is new?'));
  assert.equal(sent.length, 0, 'a repeated interaction id is not answered twice');
});

test('other servers, DMs, other commands and empty questions get a private note, no run', async () => {
  const sent = capture();
  for (const body of [ask('1', 'hi', { guild_id: '444444444444444444' }), ask('2', 'hi', { guild_id: undefined }),
    { ...ask('3', 'hi'), data: { name: 'other' } }, ask('4', '   ')]) {
    const data = await (await send(makeEnv(), body)).json();
    assert.equal(data.type, 4);
    assert.equal(data.data.flags, 64);
  }
  assert.equal(sent.length, 0);
});

test('a malformed token or application id is refused', async () => {
  capture();
  assert.equal((await send(makeEnv(), ask('5', 'hi', { token: '../../x' }))).status, 400);
  assert.equal((await send(makeEnv(), ask('6', 'hi', { application_id: 'abc' }))).status, 400);
});

test('long answers are cut under 2000 characters; allowed guilds are numeric ids', () => {
  assert.ok(discord.fitDiscord('x'.repeat(5000)).length <= 2000);
  assert.equal(discord.fitDiscord('short'), 'short');
  assert.deepEqual([...discord.allowedGuilds({ DISCORD_ALLOWED_GUILDS: '123456, bad, ,7890123' })], ['123456', '7890123']);
  assert.equal(discord.COMMAND_DEF.name, 'ask');
});
