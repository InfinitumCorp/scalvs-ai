// Connector vault: who is connected to what, and their tokens.
//
// - A visitor is identified by an HttpOnly session cookie (random 256-bit id). There are
//   no SCALVS.ai accounts yet, so whoever holds the cookie owns the connections.
// - Records live in Workers KV (binding CONNECT) under sha256(session id), sealed with
//   inf512-v1 (512-bit key material: AES-256-GCM under HKDF-SHA-512 subkeys of a 512-bit
//   master key, third_party/inf512-v1) using INF512_MASTER_KEY, so neither KV keys nor
//   values expose cookies or tokens. Without that key the legacy CONNECT_SECRET scheme
//   below still seals them (legacy AES-GCM, the pre-inf512 envelope); with neither, an
//   ephemeral dev key. Older envelopes migrate to inf512-v1 on read.

import * as F from '../third_party/inf512-v1/format.ts';
import { sealGcm, openGcm } from '../third_party/inf512-v1/web.ts';

const COOKIE = 'scalvs_sid';
const enc = new TextEncoder();
const dec = new TextDecoder();

export const INF512_PRODUCT = 'scalvs';
// One warning total (not per record) when no master key is configured.
let warnedNoMaster = false;

/**
 * The 64-byte inf512-v1 master key from env/config (INF512_MASTER_KEY, 64 bytes as hex or
 * base64), or null when it is not configured. Never logged; never committed.
 */
export async function masterKey(env) {
  const raw = cfg(env, 'INF512_MASTER_KEY');
  if (!raw) {
    if (!warnedNoMaster && typeof console !== 'undefined') {
      warnedNoMaster = true;
      console.warn('INF512_MASTER_KEY not set: records stay on the legacy CONNECT_SECRET sealing (plaintext behaviour unchanged)');
    }
    return null;
  }
  return parseMasterKey(raw);
}

function parseMasterKey(raw) {
  const s = String(raw).trim();
  let bytes = null;
  if (/^[0-9a-fA-F]{128}$/.test(s)) {
    bytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  } else {
    const norm = s.replace(/-/g, '+').replace(/_/g, '/');
    try {
      const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
      if (bin.length === 64) bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch { /* fall through */ }
  }
  if (!bytes || bytes.length !== F.MASTER_LEN) throw new Error('INF512_MASTER_KEY must be exactly 64 bytes (hex or base64)');
  return bytes;
}

export const cfg = (env, name) => env?.[name] ?? (typeof process !== 'undefined' ? process.env?.[name] : undefined);

// In chunks: spreading a large buffer (a synced copy, a long saved value) into one call overflows the stack.
const b64url = (bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const randomId = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
}

// ---------- session cookie ----------
export function readSession(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`));
  return m ? m[1] : null;
}
export function sessionCookie(sid, request) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`;
}

let devKey;

// The legacy scheme (pre-inf512-v1): raw AES-GCM under SHA-256 of "scalvs-connect:<secret>".
// Kept so records sealed before inf512-v1 still open; new writes use it only when no
// INF512_MASTER_KEY is configured.
async function legacyKey(env) {
  const secret = cfg(env, 'CONNECT_SECRET');
  if (!secret) {
    // Development only: an ephemeral key, so stored tokens die with the process.
    if (env?.CONNECT) throw new Error('CONNECT_SECRET is not set');
    devKey ??= crypto.getRandomValues(new Uint8Array(32));
    return crypto.subtle.importKey('raw', devKey, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`scalvs-connect:${secret}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function legacySeal(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await legacyKey(env), enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return b64url(out);
}

async function legacyOpenBytes(env, data) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, await legacyKey(env), data.slice(12));
  return new Uint8Array(pt);
}

// ---------- storage ----------
const memory = new Map();
const memoryKv = {
  async get(k) { const v = memory.get(k); if (!v) return null; if (v.exp && v.exp < Date.now()) { memory.delete(k); return null; } return v.value; },
  async put(k, value, opts = {}) { memory.set(k, { value, exp: opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : 0 }); },
  async delete(k) { memory.delete(k); },
  // Same shape as Workers KV list(): keys sorted, one page (cursor support kept minimal for dev/tests).
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const names = [...memory.keys()].filter((k) => k.startsWith(prefix)).sort();
    const from = cursor ? Number(cursor) : 0;
    const page = names.slice(from, from + limit);
    const done = from + limit >= names.length;
    return { keys: page.map((name) => ({ name })), list_complete: done, ...(done ? {} : { cursor: String(from + limit) }) };
  },
};
export const kv = (env) => env?.CONNECT || memoryKv;

// inf512-v1 GCM envelope, base64url. AAD binds the header and the info string
// ("inf512-v1|scalvs|<purpose>|<id>"); the id is a digest of the owner, so any owner
// string (cookie id, "cid:<sub>", storage key) fits without breaking the info format.
async function infoFor(purpose, owner) {
  if (purpose.includes('|')) throw new Error('inf512-v1 info purpose must not contain "|": ' + purpose);
  const id = owner != null && owner !== '' ? (await sha256(`rec:${owner}`)).slice(0, 32) : 'shared';
  return F.infoString(INF512_PRODUCT, purpose, id);
}

/** Seal an object as inf512-v1 (AES-256-GCM over HKDF-SHA-512 of the 512-bit master). */
export async function seal(env, obj, { purpose = 'records', owner = null } = {}) {
  const master = await masterKey(env);
  if (!master) return legacySeal(env, obj); // no master configured: legacy path, behaviour unchanged
  const info = await infoFor(purpose, owner);
  return b64url(await sealGcm(master, info, enc.encode(JSON.stringify(obj))));
}

/**
 * Open an inf512-v1 envelope; falls back to the legacy CONNECT_SECRET envelope so pre-existing
 * records still read (they migrate to inf512-v1 on their next save). Throws on tampered data.
 */
export async function open(env, text, { purpose = 'records', owner = null } = {}) {
  let raw;
  try { raw = unb64url(text); } catch { throw new Error('not a sealed record'); }
  const master = await masterKey(env);
  if (master) {
    const info = await infoFor(purpose, owner);
    try { return JSON.parse(dec.decode(await openGcm(master, info, raw))); } catch (e) { if (!(e instanceof F.Inf5Error)) throw e; }
    // Records sealed before this owner was bound into the info string used no id.
    try {
      const legacyInfo = await infoFor(purpose, null);
      if (legacyInfo !== info) return JSON.parse(dec.decode(await openGcm(master, legacyInfo, raw)));
    } catch (e) { if (!(e instanceof F.Inf5Error)) throw e; }
  }
  try {
    return JSON.parse(dec.decode(await legacyOpenBytes(env, raw)));
  } catch (e) {
    if (raw.length >= 4 && raw[0] === F.MAGIC[0] && raw[1] === F.MAGIC[1] && raw[2] === F.MAGIC[2] && raw[3] === F.MAGIC[3]) {
      // An INF5 envelope that cannot be opened: wrong or rotated INF512_MASTER_KEY, which is
      // distinguishable from plain corruption.
      const err = new Error('inf512-v1 record failed to open: check INF512_MASTER_KEY');
      err.inf512 = true;
      throw err;
    }
    throw new Error('sealed record failed to open');
  }
}

const emptyRecord = () => ({ connections: {}, custom: [] });

// A stored record that won't open is not an empty one: treating it as empty would let the next save
// replace the person's connections for good.
export class UnreadableRecord extends Error {
  constructor(cause) { super('Your saved connections could not be read, so nothing was changed. Try again later.', { cause }); }
}

// Session/connect records seal under the hashed session id as owner and purpose "records";
// loadRecord/saveRecord callers in api/_owner.js pass that owner through.
export async function loadRecord(env, sid, opts = {}) {
  const raw = await kv(env).get(`sess:${await sha256(sid)}`);
  if (!raw) return emptyRecord();
  try {
    const rec = await open(env, raw, { purpose: 'records', owner: opts.owner || 'shared' });
    return { ...emptyRecord(), ...rec };
  } catch (e) { throw new UnreadableRecord(e); }
}
export async function saveRecord(env, sid, record, opts = {}) {
  await kv(env).put(`sess:${await sha256(sid)}`,
    await seal(env, record, { purpose: 'records', owner: opts.owner || 'shared' }),
    { expirationTtl: 60 * 60 * 24 * 365 });
}

// Pending OAuth sign-ins, keyed by the `state` parameter; single use, 10 minutes.
export async function putPending(env, state, data) {
  await kv(env).put(`oauth:${await sha256(state)}`,
    await seal(env, data, { purpose: 'oauth', owner: 'pending' }), { expirationTtl: 600 });
}
export async function takePending(env, state) {
  const k = `oauth:${await sha256(state)}`;
  const raw = await kv(env).get(k);
  if (!raw) return null;
  await kv(env).delete(k);
  try { return await open(env, raw, { purpose: 'oauth', owner: 'pending' }); } catch { return null; }
}

// ---------- outbound URL guard ----------
// Custom connectors and OAuth metadata point the Worker at URLs from the internet:
// only public https endpoints are allowed. SCALVS_ALLOW_LOCAL=1 (tests, local dev)
// also allows http://localhost.
const PRIVATE_V4 = [/^10\./, /^127\./, /^0\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^192\.0\.0\./, /^192\.0\.2\./, /^198\.1[89]\./, /^198\.51\.100\./, /^203\.0\.113\./, /^(22[4-9]|2[3-5]\d)\./];
export function checkUrl(value, env) {
  let u;
  try { u = new URL(value); } catch { throw new Error('Enter a full URL, starting with https://'); }
  // "localhost." (trailing dot) is the same host as "localhost".
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (local && cfg(env, 'SCALVS_ALLOW_LOCAL') === '1') return u;
  if (u.protocol !== 'https:') throw new Error('Connector URLs must use https://');
  if (u.username || u.password) throw new Error('Put credentials in the token field, not in the URL');
  // Single-label names ("router") and the .lan / .home.arpa zones only resolve inside a network.
  if (local || !host.includes('.') || /\.(local|localhost|internal|lan|home\.arpa)$/.test(host) || host === 'home.arpa'
    || PRIVATE_V4.some((r) => r.test(host)) || host.includes(':')) {
    throw new Error('That address is not a public server');
  }
  return u;
}

/** The body as UTF-8 text, reading at most `max` bytes (the rest is never downloaded). */
export async function readUpTo(res, max) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let left = max;
  try {
    while (left > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.length > left ? value.subarray(0, left) : value;
      left -= part.length;
      text += decoder.decode(part, { stream: true });
    }
  } finally { reader.cancel().catch(() => {}); }
  return text + decoder.decode();
}
