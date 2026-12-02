// Telegram channel (OpenBot-style chat channel): people in allowed Telegram chats message a
// SCALVS.ai agent through a bot and get its answer back in the chat.
//
//   POST /api/telegram   Telegram's webhook (setWebhook with secret_token)
//
// Off (404) until these are set as Worker secrets/vars:
//   TELEGRAM_BOT_TOKEN        the bot's token from @BotFather
//   TELEGRAM_WEBHOOK_SECRET   the secret_token given to setWebhook (checked on every call)
//   TELEGRAM_ALLOWED_CHATS    comma-separated chat ids that may use it (others get a short refusal)
//
// Runs use no connected apps: a chat message is outside input. Each update is handled once
// (Telegram retries unanswered webhooks); the webhook is acknowledged at once and the reply is sent
// from ctx.waitUntil, with the run capped at 25 s (api/_channel.js).

import { kv } from './_vault.js';
import { channelAnswer, cutAt } from './_channel.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const MAX_IN = 4000;
export const CHUNK = 4000; // Telegram's message limit is 4096 characters

const env_ = (env, k) => env?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined);

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function allowedChats(env) {
  return new Set(String(env_(env, 'TELEGRAM_ALLOWED_CHATS') || '').split(',').map((s) => s.trim()).filter((s) => /^-?\d+$/.test(s)));
}

/** Split a reply into Telegram-sized messages, preferring line breaks. */
export function chunks(text, size = CHUNK) {
  const out = [];
  let rest = String(text || '').trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = cutAt(rest, size);
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  if (out.length > 5) {
    const last = out[4];
    out.length = 5;
    out[4] = `${last.slice(0, cutAt(last, size - 60))}\n\n(Answer cut short: too long for Telegram.)`;
  }
  return out;
}

let tgFetch = (...args) => fetch(...args);
/** Tests swap the Telegram API fetch. */
export function useTelegramFetch(fn) { tgFetch = fn; }

async function api(env, method, body) {
  const res = await tgFetch(`https://api.telegram.org/bot${env_(env, 'TELEGRAM_BOT_TOKEN')}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  return res?.ok ?? false;
}

/** True when the bot is configured and the chat is on the allowed list (what automations may deliver to). */
export function canSendTo(env, chatId) {
  return !!env_(env, 'TELEGRAM_BOT_TOKEN') && allowedChats(env).has(String(chatId));
}

/** Send text to an allowed chat (automation delivery). Resolves true when every part was accepted. */
export async function sendTo(env, chatId, text) {
  if (!canSendTo(env, chatId)) return false;
  let ok = true;
  for (const part of chunks(text)) ok = (await api(env, 'sendMessage', { chat_id: chatId, text: part })) && ok;
  return ok;
}

async function reply(env, chatId, text, replyTo) {
  for (const [i, part] of chunks(text).entries()) {
    await api(env, 'sendMessage', { chat_id: chatId, text: part, ...(i === 0 && replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}) });
  }
}

export async function POST(request, env, ctx) {
  const token = env_(env, 'TELEGRAM_BOT_TOKEN');
  const secret = env_(env, 'TELEGRAM_WEBHOOK_SECRET');
  if (!token || !secret) return json({ error: 'Not found' }, 404);
  if (!sameSecret(request.headers.get('x-telegram-bot-api-secret-token') || '', secret)) return json({ error: 'Not found' }, 404);
  const update = await request.json().catch(() => null);
  const msg = update?.message;
  // Anything that isn't a text message (edits, joins, stickers) is acknowledged and ignored.
  if (!msg || typeof msg.text !== 'string' || !msg.chat) return json({ ok: true });
  // Telegram resends an update it thinks failed: handle each one once.
  if (Number.isInteger(update.update_id)) {
    const key = `tg:update:${update.update_id}`;
    if (await kv(env).get(key)) return json({ ok: true });
    await kv(env).put(key, '1', { expirationTtl: 86400 });
  }
  const chatId = msg.chat.id;
  if (!allowedChats(env).has(String(chatId))) {
    // Told once per chat (a group with privacy mode off would otherwise get a refusal per message).
    const told = `tg:refused:${chatId}`;
    if (!(await kv(env).get(told))) {
      await kv(env).put(told, '1', { expirationTtl: 7 * 86400 });
      await reply(env, chatId, `This SCALVS.ai bot only answers approved chats. Chat id: ${chatId}`);
    }
    return json({ ok: true });
  }
  const text = msg.text.trim();
  if (!text) return json({ ok: true });
  if (/^\/(start|help)(@\w+)?$/i.test(text)) {
    await reply(env, chatId, 'Send me a question or a task and a SCALVS.ai agent will answer here. It can search the web.');
    return json({ ok: true });
  }
  await api(env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  // Acknowledged at once (so Telegram doesn't resend while the agent works); the reply follows.
  const work = channelAnswer(env, text.slice(0, MAX_IN), 'Telegram')
    .then((out) => reply(env, chatId, out, msg.message_id))
    .catch((e) => console.error('telegram: reply failed', e?.message || e));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json({ ok: true });
}
