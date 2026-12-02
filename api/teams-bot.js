// Microsoft Teams channel (OpenBot-style chat channel): mention the SCALVS.ai bot in a Teams
// channel or group chat, or message it directly, and a SCALVS.ai agent answers in the conversation.
//
//   POST /api/teams/messages   Azure Bot messaging endpoint (Bot Framework activities)
//
// Off (404) until these are set (an Azure Bot registration, separate from any connector app):
//   TEAMS_APP_ID            the bot's Microsoft App ID
//   TEAMS_APP_PASSWORD      the bot's client secret (used only to get a Bot Framework token)
//   TEAMS_ALLOWED_TENANTS   comma-separated Microsoft Entra tenant ids that may use it
//   TEAMS_APP_TENANT        optional: the bot's own tenant id for a single-tenant bot (default botframework.com)
//
// Every request carries a Bot Framework JWT: RS256 against Microsoft's published keys, issuer
// https://api.botframework.com, audience = TEAMS_APP_ID, and its serviceurl claim must equal the
// activity's serviceUrl (replies only go where Microsoft signed for). Acknowledged at once; the
// run continues in ctx.waitUntil. Each activity is answered once. Runs use no connected apps.

import { kv } from './_vault.js';
import { channelAnswer, cutAt } from './_channel.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const env_ = (env, k) => env?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined);
const MAX_IN = 4000;
const MAX_OUT = 20000;
const SKEW = 5 * 60; // seconds
export const ISSUER = 'https://api.botframework.com';
export const JWKS_URL = 'https://login.botframework.com/v1/.well-known/keys';
const JWKS_MS = 6 * 3600_000;

let teamsFetch = (...args) => fetch(...args);
/** Tests swap the fetch used for Microsoft's keys, tokens and replies. */
export function useTeamsFetch(fn) { teamsFetch = fn; jwks = null; botToken = null; }

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function allowedTenants(env) {
  return new Set(String(env_(env, 'TEAMS_ALLOWED_TENANTS') || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => GUID.test(s)));
}

function b64url(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const decodeJson = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

let jwks = null;
async function keys(kid, now) {
  const unknown = kid && jwks && !jwks.keys.some((k) => k && k.kid === kid);
  if (jwks && jwks.until > now && !(unknown && now - jwks.fetchedAt >= 30_000)) return jwks.keys;
  const res = await teamsFetch(JWKS_URL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
  const data = await res.json();
  jwks = { keys: Array.isArray(data.keys) ? data.keys : [], until: now + JWKS_MS, fetchedAt: now };
  return jwks.keys;
}

/** Check a Bot Framework token; returns its claims or throws. */
export async function verifyBotToken(token, { appId, channelId, now = Date.now() }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = decodeJson(parts[0]);
  const claims = decodeJson(parts[1]);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('bad algorithm');
  const jwk = (await keys(header.kid, now)).find((k) => k && k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) throw new Error('unknown key');
  // Microsoft endorses each key for the channels it may sign for.
  if (Array.isArray(jwk.endorsements) && channelId && !jwk.endorsements.includes(channelId)) throw new Error('key not endorsed for channel');
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error('bad signature');
  const t = now / 1000;
  if (claims.iss !== ISSUER) throw new Error('bad issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!appId || !aud.includes(appId)) throw new Error('bad audience');
  if (typeof claims.exp !== 'number' || claims.exp + SKEW < t) throw new Error('expired');
  if (typeof claims.nbf === 'number' && claims.nbf - SKEW > t) throw new Error('not yet valid');
  return claims;
}

// Outbound token (client credentials), kept until shortly before it expires.
let botToken = null;
async function outboundToken(env) {
  if (botToken && botToken.until > Date.now()) return botToken.value;
  const tenant = String(env_(env, 'TEAMS_APP_TENANT') || 'botframework.com').trim();
  if (!/^[A-Za-z0-9.-]+$/.test(tenant)) throw new Error('bad TEAMS_APP_TENANT');
  const res = await teamsFetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env_(env, 'TEAMS_APP_ID'), client_secret: env_(env, 'TEAMS_APP_PASSWORD'), scope: 'https://api.botframework.com/.default' }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || typeof data.access_token !== 'string') throw new Error(`token HTTP ${res.status}`);
  botToken = { value: data.access_token, until: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 - 120_000 };
  return botToken.value;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
/** The question in a Teams message: <at>mentions</at> and other markup removed. */
export function questionOf(text) {
  return String(text || '')
    .replace(/<at>[\s\S]*?<\/at>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e) => ENTITIES[e])
    .replace(/\s+/g, ' ')
    .trim();
}

export function fitTeams(text) {
  const t = String(text);
  return t.length <= MAX_OUT ? t : `${t.slice(0, cutAt(t, MAX_OUT - 50))}\n\n(Answer cut short: too long for Teams.)`;
}

async function reply(env, activity, text) {
  try {
    const base = activity.serviceUrl.replace(/\/+$/, '');
    const url = `${base}/v3/conversations/${encodeURIComponent(activity.conversation.id)}/activities/${encodeURIComponent(activity.id)}`;
    const res = await teamsFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await outboundToken(env)}` },
      body: JSON.stringify({
        type: 'message', textFormat: 'plain', text: fitTeams(text), replyToId: activity.id,
        from: activity.recipient, recipient: activity.from, conversation: { id: activity.conversation.id },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) console.error('teams: reply failed', res.status);
  } catch (e) {
    console.error('teams: reply failed', e?.message || e);
  }
}

const tenantOf = (a) => String(a?.channelData?.tenant?.id || a?.conversation?.tenantId || '').toLowerCase();

export async function POST(request, env, ctx) {
  const appId = env_(env, 'TEAMS_APP_ID');
  if (!appId || !env_(env, 'TEAMS_APP_PASSWORD')) return json({ error: 'Not found' }, 404);
  const raw = await request.text().catch(() => '');
  if (raw.length > 64 * 1024) return json({ error: 'Too large' }, 413);
  let activity;
  try { activity = JSON.parse(raw); } catch { return json({ error: 'Bad request' }, 400); }
  if (!activity || typeof activity !== 'object') return json({ error: 'Bad request' }, 400);
  const auth = request.headers.get('authorization') || '';
  let claims;
  try {
    claims = await verifyBotToken(auth.replace(/^Bearer\s+/i, ''), { appId, channelId: activity.channelId });
  } catch {
    return json({ error: 'Unauthorized' }, 401);
  }
  // The reply goes to serviceUrl with the bot's token: only where Microsoft signed for.
  let service;
  try { service = new URL(String(activity.serviceUrl || '')); } catch { return json({ error: 'Unauthorized' }, 401); }
  if (service.protocol !== 'https:' || String(claims.serviceurl || claims.serviceUrl || '').replace(/\/+$/, '') !== String(activity.serviceUrl).replace(/\/+$/, '')) {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (activity.type !== 'message' || activity.channelId !== 'msteams') return json({ ok: true });
  if (!allowedTenants(env).has(tenantOf(activity))) return json({ ok: true });
  if (!activity.id || !activity.conversation?.id || !activity.from?.id) return json({ ok: true });
  if (activity.from.id === activity.recipient?.id) return json({ ok: true }); // never answer itself
  const key = `teams:activity:${String(activity.conversation.id).slice(0, 200)}:${String(activity.id).slice(0, 100)}`;
  if (await kv(env).get(key)) return json({ ok: true });
  await kv(env).put(key, '1', { expirationTtl: 86400 });
  const question = questionOf(activity.text).slice(0, MAX_IN);
  const work = (async () => {
    const text = question ? await channelAnswer(env, question, 'Microsoft Teams') : 'Ask me a question or give me a task, and a SCALVS.ai agent will answer here.';
    await reply(env, activity, text);
  })().catch((e) => console.error('teams: reply failed', e?.message || e));
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return json({ ok: true });
}
