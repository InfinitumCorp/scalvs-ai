// Cross-device sync in the background: when someone is signed in with Cumulus ID, their agents,
// teams and Context Vault are saved to /api/sync and pulled on every other device where they sign
// in. Nothing on screen changes; signed out, the app keeps working from this browser only.
//
// Each device remembers (in localStorage, for the last account) the server version and the copy it last
// agreed with the server on, so edits made on two devices merge by item (src/sync-doc.js).

import { sanitizeDoc, mergeDocs, fingerprint, COLLECTIONS, SYNCED } from './sync-doc.js';

const META_KEY = 'scalvs.sync.v1';
const PUSH_DELAY_MS = 1500;
const PULL_EVERY_MS = 30_000;
const MAX_RETRIES = 3;
const RETRY_FIRST_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;

/** The account id inside a Cumulus ID access token (not verified here: the server verifies it). */
export function tokenSubject(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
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
  // What a browser shows for an account that has no saved copy yet, after another account used it.
  starter = () => ({ agents: [], teams: [], vault: [] }),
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
  let retryIn = 0;
  let stopped = false;

  const readMeta = () => {
    try { return JSON.parse(storage?.getItem(META_KEY) || 'null') || {}; } catch { return {}; }
  };
  const writeMeta = (m) => { try { storage?.setItem(META_KEY, JSON.stringify(m)); } catch { /* full or blocked */ } };
  const account = () => {
    const t = token();
    const cid = t && tokenSubject(t);
    return cid ? { t, cid } : null;
  };
  // This account's sync state on this browser. `switched`: the browser last synced with a different
  // account (a shared computer), so what is on screen is someone else's and must not be merged in.
  const metaFor = (cid) => {
    const m = readMeta();
    if (m.cid === cid) return { cid, version: typeof m.version === 'string' ? m.version : null, epoch: m.epoch ?? null, base: m.base ?? null };
    return { cid, version: null, epoch: null, base: null, switched: Boolean(m.cid) };
  };
  const save = (meta) => { writeMeta({ cid: meta.cid, version: meta.version, epoch: meta.epoch ?? null, base: meta.base }); return meta; };
  // The last agreed copy is only a valid merge base against the same server record (epoch).
  const baseFor = (meta, data) => (meta.version && meta.epoch && data.epoch === meta.epoch ? meta.base : null);
  // The account's copy was deleted on the server (a tombstone with its epoch). This device held that copy
  // when it last agreed with the server on the same epoch.
  const heldHere = (meta, data) => Boolean(meta.epoch) && data.epoch === meta.epoch;

  // Clears what the deleted copy put on this device: agents, teams and the vault, and the synced history.
  // Running and private runs stay (they were never synced). Then the starter items, as for a new account.
  function forgetSynced() {
    applying = true;
    try {
      update((st) => {
        for (const k of COLLECTIONS) {
          const isSynced = SYNCED[k];
          st[k] = isSynced ? (Array.isArray(st[k]) ? st[k] : []).filter((r) => r && !isSynced(r)) : [];
        }
      });
    } finally {
      applying = false;
    }
    apply(starter());
  }

  function apply(doc) {
    const clean = sanitizeDoc(doc);
    if (fingerprint(pick(getState())) === fingerprint(clean)) return;
    applying = true;
    try {
      update((st) => {
        for (const k of COLLECTIONS) {
          if (!SYNCED[k]) { st[k] = clean[k]; continue; }
          // History (runs, forecasts): keep this device's running and private items, and its own copy
          // of a synced item when nothing changed (it may hold detail that isn't synced, like screenshots).
          const isSynced = SYNCED[k];
          const local = Array.isArray(st[k]) ? st[k] : [];
          const byId = new Map(local.map((r) => [r?.id, r]));
          const one = (r) => sanitizeDoc({ [k]: [r] })[k][0];
          const synced = clean[k].map((r) => {
            const mine = byId.get(r.id);
            return mine && fingerprint(one(mine)) === fingerprint(r) ? mine : r;
          });
          // Items past the sync budget (counted over this device's items and the server's together,
          // with the same room as a real save) were never part of the synced copy, so they stay.
          // An item inside that budget but missing from the server was deleted elsewhere.
          const inBudget = new Set(sanitizeDoc({ ...clean, [k]: [...local, ...clean[k]] })[k].map((r) => r.id));
          const ids = new Set(synced.map((r) => r.id));
          const onlyHere = local.filter((r) => r && (!isSynced(r) || !inBudget.has(r.id)) && !ids.has(r.id));
          st[k] = [...onlyHere, ...synced].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        }
      });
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
    if (pullFirst || meta.switched) {
      const { status: code, data } = await request(who.t, 'GET');
      if (code !== 200) { status = code === 401 ? 'signed-out' : 'error'; return status; }
      lastPull = now();
      if (meta.switched) {
        // Another account was signed in here before: show this account's own copy, never a mix.
        apply(data.doc || starter());
        meta = save({ cid: who.cid, version: data.doc ? data.version : null, epoch: data.doc ? data.epoch : null, base: data.doc ? sanitizeDoc(data.doc) : null });
      } else if (data.deleted) {
        // Deleted on the server. A device that held that copy clears it and has nothing to upload; one that
        // never had it keeps its own items and starts the account again from them (nothing comes back).
        if (heldHere(meta, data)) {
          forgetSynced();
          meta = save({ cid: who.cid, version: null, epoch: null, base: null });
          status = 'synced';
          return status;
        }
        meta = save({ cid: who.cid, version: null, epoch: null, base: null });
      } else if (data.doc && data.version !== meta.version) {
        apply(mergeDocs(pick(getState()), data.doc, baseFor(meta, data), { isSeed }));
        meta = save({ cid: who.cid, version: data.version, epoch: data.epoch, base: sanitizeDoc(data.doc) });
      } else if (!data.doc && meta.version) {
        // The server lost its copy: upload this device's copy again, nothing is merged away.
        meta = save({ cid: who.cid, version: null, epoch: null, base: null });
      }
    }
    for (let i = 0; i < MAX_RETRIES; i++) {
      const mine = pick(getState());
      if (meta.version && fingerprint(mine) === fingerprint(meta.base)) { status = 'synced'; return status; }
      const { status: code, data } = await request(who.t, 'POST', { doc: mine, base: meta.version });
      if (code === 200) {
        meta = save({ cid: who.cid, version: data.version, epoch: data.epoch, base: sanitizeDoc(data.doc ?? mine) });
        status = 'synced';
        return status;
      }
      if (code !== 409) { status = code === 401 ? 'signed-out' : 'error'; return status; }
      if (data.deleted) {
        // The copy this save was based on was deleted on the server (see the pull above).
        const held = heldHere(meta, data);
        meta = save({ cid: who.cid, version: null, epoch: null, base: null });
        if (held) { forgetSynced(); status = 'synced'; return status; }
        continue;
      }
      if (!data.doc) {
        // The server lost its copy (or never had one): this device's copy becomes it.
        meta = save({ cid: who.cid, version: null, epoch: null, base: null });
        continue;
      }
      // Another device saved first: merge its copy with what is on this device now (including
      // edits made while the save was in flight) and try again on top of it.
      apply(mergeDocs(pick(getState()), data.doc, baseFor(meta, data), { isSeed }));
      meta = save({ cid: who.cid, version: data.version, epoch: data.epoch, base: sanitizeDoc(data.doc) });
    }
    status = 'conflict';
    return status;
  }

  // Passes never overlap; a request during one runs once it ends.
  function run(opts) {
    const go = () => pass(opts).catch(() => { status = 'error'; return status; }).then((result) => {
      // A save that failed (offline, rate limited, server error) is tried again with backoff, so it
      // isn't left waiting for the next edit. Success resets the wait.
      if (result === 'error' && !stopped) {
        retryIn = Math.min(retryIn ? retryIn * 2 : RETRY_FIRST_MS, RETRY_MAX_MS);
        if (!timer) timer = setTimer(() => { timer = null; push(); }, retryIn);
      } else if (result === 'synced') retryIn = 0;
      return result;
    });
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
    stop: () => { stopped = true; unsubscribe?.(); if (timer) clearTimer(timer); timer = null; },
    status: () => status,
  };
}
