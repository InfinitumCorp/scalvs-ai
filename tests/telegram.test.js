// Telegram channel: off without its secrets, secret-checked, allowed chats only, each update once.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_ALLOWED_CHATS']) delete process.env[k];
const tg = await import('../api/telegram.js');

function makeEnv(extra = {}) {
  const m = new Map();
  return {
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 's3cret', TELEGRAM_ALLOWED_CHATS: '42, -100777, junk',
    ...extra,
  };
}
const update = (id, text, chat = 42) => ({ update_id: id, message: { message_id: 7, chat: { id: chat, type: 'private' }, text } });
const post = (env, body, secret = 's3cret') => tg.POST(new Request('https://scalvs.test/api/telegram', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(secret ? { 'x-telegram-bot-api-secret-token': secret } : {}) },
  body: JSON.stringify(body),
}), env);

function capture() {
  const sent = [];
  tg.useTelegramFetch(async (url, init) => { sent.push({ method: url.split('/').pop(), body: JSON.parse(init.body) }); return new Response('{"ok":true}'); });
  return sent;
}

test('off (404) until the token and secret are set, and the secret must match', async () => {
  const sent = capture();
  assert.equal((await post(makeEnv({ TELEGRAM_BOT_TOKEN: '' }), update(1, 'hi'))).status, 404);
  assert.equal((await post(makeEnv({ TELEGRAM_WEBHOOK_SECRET: '' }), update(1, 'hi'))).status, 404);
  assert.equal((await post(makeEnv(), update(1, 'hi'), 'wrong')).status, 404);
  assert.equal((await post(makeEnv(), update(1, 'hi'), null)).status, 404);
  assert.equal(sent.length, 0);
});

test('chats not on the list get a refusal with their id, and no run', async () => {
  const sent = capture();
  const res = await post(makeEnv(), update(2, 'what is 2+2', 999));
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'sendMessage');
  assert.match(sent[0].body.text, /only answers approved chats.*999/);
});

test('/start answers with help; other text runs the agent and replies in the chat', async () => {
  let sent = capture();
  await post(makeEnv(), update(3, '/start'));
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /SCALVS\.ai agent/);

  sent = capture();
  const res = await post(makeEnv(), update(4, 'Summarize today', -100777));
  assert.equal(res.status, 200);
  assert.equal(sent[0].method, 'sendChatAction');
  const msg = sent.find((s) => s.method === 'sendMessage');
  assert.equal(msg.body.chat_id, -100777);
  assert.equal(msg.body.reply_parameters.message_id, 7);
  assert.ok(msg.body.text.length > 0); // no model configured here: a clear error is sent back
});

test('each update is handled once (Telegram retries)', async () => {
  const env = makeEnv();
  let sent = capture();
  await post(env, update(5, '/help'));
  assert.equal(sent.length, 1);
  sent = capture();
  await post(env, update(5, '/help'));
  assert.equal(sent.length, 0);
});

test('non-text updates are acknowledged and ignored', async () => {
  const sent = capture();
  const res = await post(makeEnv(), { update_id: 6, edited_message: { chat: { id: 42 }, text: 'x' } });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 0);
});

test('chunks split long replies on line breaks, at most 5 messages', () => {
  const long = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
  const parts = tg.chunks(long);
  assert.ok(parts.every((p) => p.length <= tg.CHUNK));
  assert.ok(parts.length <= 5);
  assert.ok(parts[1].startsWith('line '));
  assert.deepEqual(tg.chunks(''), []);
  assert.deepEqual([...tg.allowedChats(makeEnv())], ['42', '-100777']);
});
