// Cross-device sync in the background: when someone is signed in with Cumulus ID, their agents,
// teams and Context Vault are saved to /api/sync and pulled on every other device where they sign
// in. Nothing on screen changes; signed out, the app keeps working from this browser only.
//
// Each device remembers (in localStorage, per account) the server revision and the copy it last
// agreed with the server on, so edits made on two devices merge by item (src/sync-doc.js).

import { sanitizeDoc, mergeDocs, fingerprint, COLLECTIONS } from './sync-doc.js';

const META_KEY = 'scalvs.sync.v1';
const PUSH_DELAY_MS = 1500;
const PULL_EVERY_MS = 30_000;
const MAX_RETRIES = 3;

/** The account id inside a Cumulus ID access token (not verified here: the server verifies it). */
export function tokenSubject(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(decodeURIComponent(escape(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))));
    return typeof claims?.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

/** The synced part of the app state. */
export const pick = (state) => sanitizeDoc(Object.fromEntries(COLLECTIONS.map((k) => [k, state?.[k]])));

/**
 * Start syncing. Everything is injected so tests can drive it without a browser.
 * Returns { pull, push, flush, stop, status } where status() reports the last result.
 */
export function createSync({
  getState, update, subscribe,
  token = () => null,
  fetch: fetchFn = (...a) => globalThis.fetch(...a),
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  isSeed = () => false,
  endpoint = '/api/sync',
  delay = PUSH_DELAY_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  now = () => Date.now(),
} = {}) {
  let applying = false;
  let timer = null;
  let busy = null;
  let lastPull = 0;
  let status = 'idle';

  const readMeta = () => {
    try { return JSON.parse(storage?.getItem(META_KEY) || 'null') || {}; } catch { return {}; }
  };
  const writeMeta = (m) => { try { storage?.setItem(META_KEY, JSON.stringify(m)); } catch { /* full or blocked */ } };
  const account = () => {
    const t = token();
    const cid = t && tokenSubject(t);
    return cid ? { t, cid } : null;
  };
  const metaFor = (cid) => {
    const m = readMeta();
    return m.cid === cid ? m : { cid, rev: 0, base: null };
  };

  function apply(doc) {
    const clean = sanitizeDoc(doc);
    if (fingerprint(pick(getState())) === fingerprint(clean)) return;
    applying = true;
    try {
      update((st) => { for (const k of COLLECTIONS) st[k] = clean[k]; });
    } finally {
      applying = false;
    }
  }

  async function request(t, method, body) {
    const text = body ? JSON.stringify(body) : undefined;
    const res = await fetchFn(endpoint, {
      method,
      headers: { authorization: `Bearer ${t}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: text,
      // A save started as the tab closes still reaches the server (browsers allow 64 KB with keepalive).
      ...(text && text.length < 60_000 ? { keepalive: true } : {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  // One sync pass: pull, merge, and push if this device has something the server lacks.
  async function pass({ pullFirst }) {
    const who = account();
    if (!who) { status = 'signed-out'; return status; }
    let meta = metaFor(who.cid);
    if (pullFirst) {
      const { status: code, data } = await request(who.t, 'GET');
      if (code !== 200) { status = code === 401 ? 'signed-out' : 'error'; return status; }
      lastPull = now();
      if (data.doc && data.rev !== meta.rev) {
        apply(mergeDocs(pick(getState()), data.doc, meta.rev ? meta.base : null, { isSeed }));
        meta = { cid: who.cid, rev: data.rev, base: sanitizeDoc(data.doc) };
        writeMeta(meta);
      }
    }
    for (let i = 0; i < MAX_RETRIES; i++) {
      const mine = pick(getState());
      if (meta.rev && fingerprint(mine) === fingerprint(meta.base)) { status = 'synced'; return status; }
      const { status: code, data } = await request(who.t, 'POST', { doc: mine, baseRev: meta.rev || 0 });
      if (code === 200) {
        meta = { cid: who.cid, rev: data.rev, base: sanitizeDoc(data.doc ?? mine) };
        writeMeta(meta);
        status = 'synced';
        return status;
      }
      if (code !== 409) { status = code === 401 ? 'signed-out' : 'error'; return status; }
      if (!data.doc) {
        // The server lost its copy (or never had one): this device's copy becomes it, nothing is merged away.
        meta = { cid: who.cid, rev: Number.isInteger(data.rev) ? data.rev : 0, base: null };
        continue;
      }
      // Another device saved first: merge with its copy and try again on top of it.
      apply(mergeDocs(mine, data.doc, meta.rev ? meta.base : null, { isSeed }));
      meta = { cid: who.cid, rev: data.rev, base: sanitizeDoc(data.doc) };
      writeMeta(meta);
    }
    status = 'conflict';
    return status;
  }

  // Passes never overlap; a request during one runs once it ends.
  function run(opts) {
    const go = () => pass(opts).catch(() => { status = 'error'; return status; });
    busy = (busy || Promise.resolve()).then(go, go);
    const mine = busy;
    mine.finally(() => { if (busy === mine) busy = null; });
    return mine;
  }

  const pull = () => run({ pullFirst: true });
  const push = () => run({ pullFirst: false });

  const unsubscribe = subscribe(() => {
    if (applying || !account()) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; push(); }, delay);
  });

  return {
    pull,
    push,
    /** Pull if the last pull is older than 30 s (focus, tab shown). */
    maybePull: () => (now() - lastPull >= PULL_EVERY_MS ? pull() : Promise.resolve(status)),
    /** Push now if a save is waiting. */
    flush: () => {
      if (!timer) return busy || Promise.resolve(status);
      clearTimer(timer);
      timer = null;
      return push();
    },
    stop: () => { unsubscribe?.(); if (timer) clearTimer(timer); timer = null; },
    status: () => status,
  };
}
