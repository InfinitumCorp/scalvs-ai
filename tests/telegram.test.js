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

test('a chat not on the list is told once, not on every message', async () => {
  const env = makeEnv();
  let sent = capture();
  await post(env, update(20, 'hi', 555));
  assert.equal(sent.length, 1);
  sent = capture();
  await post(env, update(21, 'hi again', 555));
  assert.equal(sent.length, 0);
});

test('the reply is sent from waitUntil when the platform has it', async () => {
  const sent = capture();
  const waits = [];
  const res = await tg.POST(new Request('https://scalvs.test/api/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's3cret' }, body: JSON.stringify(update(22, 'question')),
  }), makeEnv(), { waitUntil: (p) => waits.push(p) });
  assert.equal(res.status, 200);
  assert.equal(waits.length, 1);
  await Promise.all(waits);
  assert.ok(sent.some((s) => s.method === 'sendMessage'));
});

test('over 5 messages: the last one says the answer was cut; surrogate pairs are never split', async () => {
  const parts = tg.chunks('y'.repeat(tg.CHUNK * 7));
  assert.equal(parts.length, 5);
  assert.match(parts[4], /Answer cut short/);
  assert.ok(parts.every((p) => p.length <= tg.CHUNK));
  const emoji = 'a'.repeat(tg.CHUNK - 1) + '😀' + 'b'.repeat(10);
  const [first, second] = tg.chunks(emoji);
  assert.ok(!/[\uD800-\uDBFF]$/.test(first));
  assert.ok(second.startsWith('😀'));
});

test('channelAnswer gives up after its time limit with a clear message', async () => {
  const { channelAnswer, cutAt } = await import('../api/_channel.js');
  const out = await channelAnswer(makeEnv(), 'x', 'Telegram', { timeoutMs: 0 });
  assert.equal(typeof out, 'string');
  assert.ok(out.startsWith('Sorry'));
  assert.equal(cutAt('ab😀', 3), 2);
  assert.equal(cutAt('abc', 5), 5);
});

test('channels take OpenBot-style /skills', async () => {
  const { channelAnswer } = await import('../api/_channel.js');
  const list = await channelAnswer(makeEnv(), '/skills', 'Telegram');
  assert.match(list, /^Skills \(start a message with one\):\n\/summarize — /);
  assert.equal(await channelAnswer(makeEnv(), '/skills@MyBot', 'Telegram'), list);
  assert.match(await channelAnswer(makeEnv(), '/summarize', 'Slack'), /^Add your text after \/summarize/);
  assert.match(await channelAnswer(makeEnv(), '/plan@MyBot', 'Telegram'), /^Add your text after \/plan/);
  // With text, or an unknown /word, it is a normal run (no model here, so it answers with an error text).
  assert.doesNotMatch(await channelAnswer(makeEnv(), '/summarize@MyBot some text', 'Telegram', { timeoutMs: 0 }), /^Add your text/);
  assert.doesNotMatch(await channelAnswer(makeEnv(), '/nonsense hello', 'Telegram', { timeoutMs: 0 }), /^Add your text|^Skills/);
});
