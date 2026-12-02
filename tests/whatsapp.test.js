// WhatsApp channel: verification handshake, signed requests only, allowed numbers only, each message once.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'WHATSAPP_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_ALLOWED_NUMBERS', 'WHATSAPP_PHONE_ID']) delete process.env[k];
const wa = await import('../api/whatsapp.js');

function makeEnv(extra = {}) {
  const m = new Map();
  return {
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    WHATSAPP_TOKEN: 'tok', WHATSAPP_APP_SECRET: 'appsecret', WHATSAPP_VERIFY_TOKEN: 'verify-me', WHATSAPP_ALLOWED_NUMBERS: '+15551230001, 15551230002',
    ...extra,
  };
}
const payload = (messages, phoneId = '109912345') => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneId }, messages } }] }] });
const text = (id, from, body) => ({ id, from, type: 'text', text: { body } });
async function post(env, body, { secret = 'appsecret', ctx } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = { 'content-type': 'application/json', 'x-hub-signature-256': await wa.signature(secret, raw) };
  return wa.POST(new Request('https://scalvs.test/api/whatsapp', { method: 'POST', headers, body: raw }), env, ctx);
}
function capture() {
  const sent = [];
  wa.useWhatsAppFetch(async (url, init) => { sent.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) }); return new Response('{}'); });
  return sent;
}
const hook = (env, q) => wa.GET(new Request(`https://scalvs.test/api/whatsapp?${new URLSearchParams(q)}`), env);

test('off without its secrets; wrong or missing signatures are refused', async () => {
  capture();
  assert.equal((await post(makeEnv({ WHATSAPP_APP_SECRET: '' }), payload([text('m1', '15551230001', 'hi')]))).status, 404);
  assert.equal((await post(makeEnv(), payload([text('m1', '15551230001', 'hi')]), { secret: 'wrong' })).status, 404);
  const none = await wa.POST(new Request('https://scalvs.test/api/whatsapp', { method: 'POST', body: '{}' }), makeEnv());
  assert.equal(none.status, 404);
  assert.equal((await hook(makeEnv({ WHATSAPP_VERIFY_TOKEN: '' }), { 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': 'x' })).status, 404);
});

test('verification handshake echoes the challenge only for the right token', async () => {
  const ok = await hook(makeEnv(), { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '12345' });
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '12345');
  assert.equal((await hook(makeEnv(), { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' })).status, 404);
  assert.equal((await hook(makeEnv(), { 'hub.mode': 'other', 'hub.verify_token': 'verify-me', 'hub.challenge': '1' })).status, 404);
});

test('an allowed number gets an answer in the same chat, once', async () => {
  const env = makeEnv();
  const sent = capture();
  const waits = [];
  const body = payload([text('wamid.A', '15551230001', 'what is new?')]);
  const res = await post(env, body, { ctx: { waitUntil: (p) => waits.push(p) } });
  assert.equal(res.status, 200);
  await Promise.all(waits);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /graph\.facebook\.com\/v\d+\.\d+\/109912345\/messages$/);
  assert.equal(sent[0].auth, 'Bearer tok');
  assert.equal(sent[0].body.to, '15551230001');
  assert.equal(sent[0].body.context.message_id, 'wamid.A');
  assert.equal(sent[0].body.messaging_product, 'whatsapp');
  assert.ok(sent[0].body.text.body.length > 0);
  // Meta resends: the same message id is not answered again.
  await post(env, body);
  assert.equal(sent.length, 1);
});

test('strangers, statuses, non-text messages and other business numbers get nothing', async () => {
  const env = makeEnv({ WHATSAPP_PHONE_ID: '109912345' });
  const sent = capture();
  await post(env, payload([text('m2', '15559999999', 'hello')]));
  await post(env, payload([{ id: 'm3', from: '15551230001', type: 'image', image: { id: 'x' } }]));
  await post(env, payload([text('m4', '15551230001', 'hi')], '222233334'));
  await post(env, { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '109912345' }, statuses: [{ id: 's1', status: 'delivered' }] } }] }] });
  await post(env, { object: 'page', entry: [] });
  await post(env, 'not json');
  assert.equal(sent.length, 0);
});

test('long answers are cut for WhatsApp and a leading + in the allow list is accepted', () => {
  assert.ok(wa.allowedNumbers(makeEnv()).has('15551230001'));
  const cut = wa.fitWhatsApp('x'.repeat(9000));
  assert.ok(cut.length <= 4096);
  assert.match(cut, /cut short/);
  assert.equal(wa.fitWhatsApp('  short  '), 'short');
});
