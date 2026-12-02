// Discord channel (OpenBot-style chat channel): type /ask in an allowed Discord server and a
// SCALVS.ai agent answers in the channel.
//
//   POST /api/discord/interactions   the Discord application's Interactions Endpoint URL
//
// Off (404) until these are set:
//   DISCORD_PUBLIC_KEY       the application's public key (hex); every request's Ed25519 signature is checked
//   DISCORD_ALLOWED_GUILDS   comma-separated server (guild) ids that may use it
//
// The /ask command is registered once with scripts/discord-register.mjs (needs the bot token, which
// the Worker itself never uses). Discord wants an answer within 3 s, so the interaction is deferred
// at once and the answer is written into that reply from ctx.waitUntil through the interaction
// webhook (valid 15 minutes, no bot token). Answers never ping anyone. Runs use no connected apps.

import { kv } from './_vault.js';
import { channelAnswer, cutAt } from './_channel.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const env_ = (env, k) => env?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined);
const MAX_IN = 4000;
const MAX_OUT = 2000; // Discord's message limit
const SKEW = 5 * 60; // seconds
const API = 'https://discord.com/api/v10';

// Interaction and response types (Discord API v10).
const PING = 1, COMMAND = 2;
const PONG = 1, MESSAGE = 4, DEFERRED = 5;
const EPHEMERAL = 64;

export const COMMAND_DEF = {
  name: 'ask',
  description: 'Ask a SCALVS.ai agent',
  type: 1,
  options: [{ type: 3, name: 'question', description: 'Your question or task', required: true, max_length: MAX_IN }],
};

const fromHex = (h) => {
  if (typeof h !== 'string' || !/^([0-9a-f]{2})+$/i.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** True when signatureHex is the Ed25519 signature of timestamp + body under publicKeyHex. */
export async function verify(publicKeyHex, signatureHex, timestamp, body) {
  const key = fromHex(publicKeyHex);
  const sig = fromHex(signatureHex);
  if (!key || key.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    const k = await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, k, sig, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

export function allowedGuilds(env) {
  return new Set(String(env_(env, 'DISCORD_ALLOWED_GUILDS') || '').split(',').map((s) => s.trim()).filter((s) => /^\d{5,25}$/.test(s)));
}

export function fitDiscord(text) {
  const t = String(text);
  return t.length <= MAX_OUT ? t : `${t.slice(0, cutAt(t, MAX_OUT - 40))}\n\n(Answer cut short: too long.)`;
}

/** The question from an /ask interaction. */
export function questionOf(data) {
  const opt = (data?.options || []).find((o) => o?.name === 'question');
  return typeof opt?.value === 'string' ? opt.value.trim().slice(0, MAX_IN) : '';
}

let discordFetch = (...args) => fetch(...args);
/** Tests swap the Discord API fetch. */
export function useDiscordFetch(fn) { discordFetch = fn; }

async function editReply(appId, token, content) {
  try {
    const res = await discordFetch(`${API}/webhooks/${appId}/${token}/messages/@original`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      // allowed_mentions empty: model output can never ping @everyone, roles or people.
      body: JSON.stringify({ content: fitDiscord(content), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) console.error('discord: reply failed', res.status);
  } catch (e) {
    console.error('discord: reply failed', e?.message || e);
  }
}

const say = (content) => json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

export async function POST(request, env, ctx) {
  const publicKey = env_(env, 'DISCORD_PUBLIC_KEY');
  if (!publicKey) return json({ error: 'Not found' }, 404);
  const raw = await request.text().catch(() => '');
  if (raw.length > 64 * 1024) return json({ error: 'Too large' }, 413);
  const ts = request.headers.get('x-signature-timestamp') || '';
  // Discord itself sends bad signatures to check the endpoint refuses them: that answer must be 401.
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > SKEW) return json({ error: 'Bad signature' }, 401);
  if (!(await verify(publicKey, request.headers.get('x-signature-ed25519') || '', ts, raw))) return json({ error: 'Bad signature' }, 401);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Bad request' }, 400); }
  if (body.type === PING) return json({ type: PONG });
  if (body.type !== COMMAND || body.data?.name !== COMMAND_DEF.name) return say('This command is not supported.');
  if (!body.guild_id || !allowedGuilds(env).has(String(body.guild_id))) return say('SCALVS.ai is not available here.');
  const appId = String(body.application_id || '');
  const token = String(body.token || '');
  if (!/^\d{5,25}$/.test(appId) || !/^[A-Za-z0-9._-]{20,500}$/.test(token)) return json({ error: 'Bad request' }, 400);
  if (typeof body.id === 'string') {
    const key = `discord:interaction:${body.id}`;
    if (await kv(env).get(key)) return json({ type: DEFERRED });
    await kv(env).put(key, '1', { expirationTtl: 3600 });
  }
  const question = questionOf(body.data);
  if (!question) return say('Ask me a question or give me a task, and a SCALVS.ai agent will answer here.');
  const work = (async () => {
    await editReply(appId, token, await channelAnswer(env, question, 'Discord'));
  })().catch((e) => console.error('discord: reply failed', e?.message || e));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json({ type: DEFERRED });
}
