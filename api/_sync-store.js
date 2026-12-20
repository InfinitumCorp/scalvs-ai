// Where /api/sync keeps each account's record, behind one small interface:
//
//   read(key)                -> { version, epoch, updatedAt, sealed } | null
//   write(key, base, entry)  -> { ok: true } | { ok: false, current }   (saves only if the stored version is `base`)
//
// With the SYNC_RECORD Durable Object bound (wrangler.jsonc), each account has one object that
// does the version check and the write as a single step, so two devices saving at once can't
// both win. Without it (npm run dev, tests, or before the binding is deployed) Workers KV is
// used: same behaviour, but its read-then-write is not atomic across regions.
//
// `sealed` is the account's copy encrypted by api/sync.js; versions and epochs are random ids.
import { kv } from './_vault.js';

// The largest sealed copy kept. api/sync.js admits 256K characters (src/sync-doc.js MAX_BYTES), which
// is up to 3 UTF-8 bytes each (CJK) plus the fields the sanitizer fills in, then 4/3 as base64url:
// about 1.2M characters. It stays under the Durable Object's 2 MB per value.
export const MAX_SEALED_CHARS = 1536 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SEALED_RE = /^[A-Za-z0-9_\-+/=.:]+$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A stored or to-be-stored entry: version and (optional) epoch are short ids, sealed is bounded text. */
export function validEntry(e) {
  if (!isPlainObject(e)) return false;
  if (typeof e.version !== 'string' || !ID_RE.test(e.version)) return false;
  if (e.epoch !== undefined && e.epoch !== null && (typeof e.epoch !== 'string' || !ID_RE.test(e.epoch))) return false;
  if (e.updatedAt !== undefined && e.updatedAt !== null && !(typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) && e.updatedAt >= 0)) return false;
  return typeof e.sealed === 'string' && e.sealed.length > 0 && e.sealed.length <= MAX_SEALED_CHARS && SEALED_RE.test(e.sealed);
}

// Only the known fields are ever written, so nothing extra rides along into storage.
const cleanEntry = (e) => {
  const out = { version: e.version, sealed: e.sealed };
  if (typeof e.epoch === 'string') out.epoch = e.epoch;
  if (typeof e.updatedAt === 'number') out.updatedAt = e.updatedAt;
  return out;
};
const validBase = (b) => b === null || (typeof b === 'string' && ID_RE.test(b));
const valid = validEntry;

export function kvSyncStore(env) {
  const store = kv(env);
  const read = async (key) => {
    const raw = await store.get(key);
    if (!raw) return null;
    try { const e = JSON.parse(raw); return valid(e) ? e : null; } catch { return null; }
  };
  return {
    atomic: false,
    read,
    async write(key, base, entry) {
      if (!validBase(base) || !valid(entry)) throw new Error('sync store: bad entry');
      const current = await read(key);
      if ((current?.version ?? null) !== base) return { ok: false, current };
      await store.put(key, JSON.stringify(cleanEntry(entry)));
      return { ok: true };
    },
  };
}

export function durableSyncStore(namespace) {
  const stub = (key) => namespace.get(namespace.idFromName(key));
  const call = async (key, body) => {
    const res = await stub(key).fetch('https://sync-record/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`sync record HTTP ${res.status}`);
    // A body that is not an object (null, a string) is an empty answer: read finds no record, write reports not ok.
    const out = await res.json().catch(() => null);
    return out && typeof out === 'object' && !Array.isArray(out) ? out : {};
  };
  return {
    atomic: true,
    read: async (key) => {
      const current = (await call(key, { op: 'read' })).current ?? null;
      return valid(current) ? current : null;
    },
    write: (key, base, entry) => call(key, { op: 'write', base, entry }),
  };
}

export const syncStore = (env) => (env?.SYNC_RECORD ? durableSyncStore(env.SYNC_RECORD) : kvSyncStore(env));

/**
 * The Durable Object: one per account (named by the hashed key), holding that account's sealed
 * record. A Durable Object runs one request's storage steps at a time, so the compare and the put
 * below can't interleave with another save.
 */
export class SyncRecord {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    if (request.method !== 'POST') return Response.json({ error: 'method not allowed' }, { status: 405, headers: { allow: 'POST' } });
    let body;
    try { body = await request.json(); } catch { return Response.json({ error: 'bad request' }, { status: 400 }); }
    if (!isPlainObject(body)) return Response.json({ error: 'bad request' }, { status: 400 });
    const stored = (await this.storage.get('record')) ?? null;
    // A stored value that is not a valid entry (older shape, damaged) reads as no record, so the
    // next save on base null replaces it instead of being stuck behind it forever.
    const current = valid(stored) ? stored : null;
    if (body.op === 'read') return Response.json({ current });
    if (body.op === 'write' && valid(body.entry) && validBase(body.base)) {
      if ((current?.version ?? null) !== body.base) return Response.json({ ok: false, current });
      await this.storage.put('record', cleanEntry(body.entry));
      return Response.json({ ok: true });
    }
    return Response.json({ error: 'bad request' }, { status: 400 });
  }
}
