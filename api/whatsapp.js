// WhatsApp channel (OpenBot-style chat channel): people on an approved list message the SCALVS.ai
// WhatsApp Business number and a SCALVS.ai agent answers in the chat (WhatsApp Cloud API).
//
//   GET  /api/whatsapp   Meta's webhook verification (hub.verify_token)
//   POST /api/whatsapp   incoming messages (X-Hub-Signature-256 checked with the app secret)
//
// Off (404) until these are set:
//   WHATSAPP_TOKEN            permanent access token of the Cloud API app (secret)
//   WHATSAPP_APP_SECRET       the Meta app secret, signs every webhook call (secret)
//   WHATSAPP_VERIFY_TOKEN     any long random string, given to Meta when the webhook is set up (secret)
//   WHATSAPP_ALLOWED_NUMBERS  comma-separated phone numbers (digits, country code first) that may use it
//   WHATSAPP_PHONE_ID         optional: only messages sent to this business number id are answered
//
// Meta resends a webhook it thinks failed, so the call is acknowledged at once and the reply is sent
// from ctx.waitUntil (run capped at 25 s, api/_channel.js); each message id is handled once. Runs use no
// connected apps. Numbers that are not on the list get no reply (a business number must not answer strangers).

import { kv } from './_vault.js';
import { channelAnswer, cutAt } from './_channel.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const env_ = (env, k) => env?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined);
const MAX_IN = 4000;
export const MAX_OUT = 4000; // WhatsApp text bodies are limited to 4096 characters

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function signature(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `sha256=${hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))}`;
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !b) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function allowedNumbers(env) {
  return new Set(String(env_(env, 'WHATSAPP_ALLOWED_NUMBERS') || '').split(',').map((s) => s.trim().replace(/^\+/, '')).filter((s) => /^\d{6,16}$/.test(s)));
}

export function fitWhatsApp(text) {
  const t = String(text).trim();
  return t.length <= MAX_OUT ? t : `${t.slice(0, cutAt(t, MAX_OUT - 50))}\n\n(Answer cut short: too long for WhatsApp.)`;
}

let waFetch = (...args) => fetch(...args);
/** Tests swap the WhatsApp Cloud API fetch. */
export function useWhatsAppFetch(fn) { waFetch = fn; }

async function send(env, phoneId, to, text, replyTo) {
  try {
    const res = await waFetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env_(env, 'WHATSAPP_TOKEN')}` },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: fitWhatsApp(text), preview_url: false }, ...(replyTo ? { context: { message_id: replyTo } } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) console.error('whatsapp: send failed', res.status);
  } catch (e) {
    console.error('whatsapp: send failed', e?.message || e);
  }
}

export async function GET(request, env) {
  const verify = env_(env, 'WHATSAPP_VERIFY_TOKEN');
  if (!env_(env, 'WHATSAPP_TOKEN') || !env_(env, 'WHATSAPP_APP_SECRET') || !verify) return json({ error: 'Not found' }, 404);
  const q = new URL(request.url).searchParams;
  if (q.get('hub.mode') !== 'subscribe' || !same(q.get('hub.verify_token') || '', verify)) return json({ error: 'Not found' }, 404);
  return new Response(String(q.get('hub.challenge') || '').slice(0, 200), { status: 200, headers: { 'content-type': 'text/plain' } });
}

export async function POST(request, env, ctx) {
  const secret = env_(env, 'WHATSAPP_APP_SECRET');
  if (!env_(env, 'WHATSAPP_TOKEN') || !secret) return json({ error: 'Not found' }, 404);
  const raw = await request.text().catch(() => '');
  if (raw.length > 256 * 1024) return json({ error: 'Too large' }, 413);
  if (!same(request.headers.get('x-hub-signature-256') || '', await signature(secret, raw))) return json({ error: 'Not found' }, 404);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: true }); }
  if (body?.object !== 'whatsapp_business_account') return json({ ok: true });
  const allowed = allowedNumbers(env);
  const onlyPhone = env_(env, 'WHATSAPP_PHONE_ID');
  const jobs = [];
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value;
      const phoneId = String(value?.metadata?.phone_number_id || '');
      if (!/^\d{5,20}$/.test(phoneId) || (onlyPhone && phoneId !== onlyPhone)) continue;
      // Delivery receipts and other statuses arrive in value.statuses: only messages are answered.
      for (const m of Array.isArray(value?.messages) ? value.messages : []) {
        const from = String(m?.from || '');
        const text = m?.type === 'text' && typeof m.text?.body === 'string' ? m.text.body.trim() : '';
        if (!text || !/^\d{6,16}$/.test(from) || typeof m.id !== 'string' || !allowed.has(from)) continue;
        const key = `wa:msg:${m.id.slice(0, 200)}`;
        if (await kv(env).get(key)) continue;
        await kv(env).put(key, '1', { expirationTtl: 86400 });
        jobs.push(channelAnswer(env, text.slice(0, MAX_IN), 'WhatsApp')
          .then((out) => send(env, phoneId, from, out, m.id))
          .catch((e) => console.error('whatsapp: reply failed', e?.message || e)));
      }
    }
  }
  const work = Promise.all(jobs);
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json({ ok: true });
}
