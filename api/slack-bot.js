// Slack channel (OpenBot-style chat channel): mention the SCALVS.ai bot in a channel, or send it a
// direct message, and a SCALVS.ai agent answers in the thread.
//
//   POST /api/slack/events   Slack Events API request URL (app_mention, message.im)
//
// Off (404) until these are set (a Slack app separate from the Slack connector's OAuth app):
//   SLACK_BOT_TOKEN        the app's bot token (xoxb-...), scopes app_mentions:read, im:history, chat:write
//   SLACK_SIGNING_SECRET   the app's signing secret (every request's signature is checked)
//   SLACK_ALLOWED_TEAMS    comma-separated workspace (team) ids that may use it
//
// Slack wants an answer within 3 s and retries otherwise, so the request is acknowledged at once and
// the run continues in the background (ctx.waitUntil); retries and repeated event ids are ignored.
// Runs use no connected apps.

import { kv } from './_vault.js';
import { channelAnswer, cutAt } from './_channel.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const env_ = (env, k) => env?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined);
const MAX_IN = 4000;
const SKEW = 5 * 60; // seconds

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function signature(secret, timestamp, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `v0=${hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${timestamp}:${body}`)))}`;
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function allowedTeams(env) {
  return new Set(String(env_(env, 'SLACK_ALLOWED_TEAMS') || '').split(',').map((s) => s.trim()).filter((s) => /^[A-Z0-9]+$/.test(s)));
}

/** The question in a Slack message: mentions of users/bots removed. */
export function questionOf(text) {
  return String(text || '').replace(/<@[A-Z0-9]+(\|[^>]*)?>/g, '').trim();
}

let slackFetch = (...args) => fetch(...args);
/** Tests swap the Slack API fetch. */
export function useSlackFetch(fn) { slackFetch = fn; }

const MAX_OUT = 12000;
export function fitSlack(text) {
  const t = String(text);
  return t.length <= MAX_OUT ? t : `${t.slice(0, cutAt(t, MAX_OUT - 50))}\n\n(Answer cut short: too long for Slack.)`;
}

async function post(env, channel, text, threadTs) {
  try {
    const res = await slackFetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${env_(env, 'SLACK_BOT_TOKEN')}` },
      body: JSON.stringify({ channel, text: fitSlack(text), ...(threadTs ? { thread_ts: threadTs } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    // Slack reports errors (not_in_channel, missing_scope...) as HTTP 200 with ok: false.
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) console.error('slack: chat.postMessage failed', res.status, data.error || '');
  } catch (e) {
    console.error('slack: chat.postMessage failed', e?.message || e);
  }
}

export async function POST(request, env, ctx) {
  const secret = env_(env, 'SLACK_SIGNING_SECRET');
  if (!env_(env, 'SLACK_BOT_TOKEN') || !secret) return json({ error: 'Not found' }, 404);
  const raw = await request.text().catch(() => '');
  if (raw.length > 64 * 1024) return json({ error: 'Too large' }, 413);
  const ts = request.headers.get('x-slack-request-timestamp') || '';
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > SKEW) return json({ error: 'Not found' }, 404);
  if (!same(request.headers.get('x-slack-signature') || '', await signature(secret, ts, raw))) return json({ error: 'Not found' }, 404);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Bad request' }, 400); }
  if (body.type === 'url_verification') return json({ challenge: String(body.challenge || '') });
  if (body.type !== 'event_callback') return json({ ok: true });
  // Slack retries when the first answer took over 3 s; the first delivery is already being handled.
  if (request.headers.get('x-slack-retry-num')) return json({ ok: true });
  if (!allowedTeams(env).has(String(body.team_id || ''))) return json({ ok: true });
  const ev = body.event || {};
  // Only mentions and direct messages from people (never bots, edits or other subtypes: no loops).
  const isDm = ev.type === 'message' && ev.channel_type === 'im' && !ev.subtype;
  if ((ev.type !== 'app_mention' && !isDm) || ev.bot_id || ev.subtype === 'bot_message') return json({ ok: true });
  if (typeof body.event_id === 'string') {
    const key = `slack:event:${body.event_id}`;
    if (await kv(env).get(key)) return json({ ok: true });
    await kv(env).put(key, '1', { expirationTtl: 86400 });
  }
  const question = questionOf(ev.text).slice(0, MAX_IN);
  const thread = ev.thread_ts || ev.ts;
  const work = (async () => {
    const text = question ? await channelAnswer(env, question, 'Slack') : 'Ask me a question or give me a task, and a SCALVS.ai agent will answer here.';
    await post(env, ev.channel, text, thread);
  })().catch((e) => console.error('slack: reply failed', e?.message || e));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json({ ok: true });
}
