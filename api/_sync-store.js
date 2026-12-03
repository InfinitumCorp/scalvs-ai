// Where /api/sync keeps each account's record, behind one small interface:
//
//   read(key)                -> { version, epoch, updatedAt, sealed } | null
//   write(key, base, entry)  -> { ok: true } | { ok: false, current }   (saves only if the stored version is `base`)
//   remove(key)              -> erases the record (account deletion)
//
// With the SYNC_RECORD Durable Object bound (wrangler.jsonc), each account has one object that
// does the version check and the write as a single step, so two devices saving at once can't
// both win. Without it (npm run dev, tests, or before the binding is deployed) Workers KV is
// used: same behaviour, but its read-then-write is not atomic across regions.
//
// `sealed` is the account's copy encrypted by api/sync.js; versions and epochs are random ids.
import { kv } from './_vault.js';

const valid = (e) => e && typeof e === 'object' && typeof e.version === 'string' && typeof e.sealed === 'string';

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
      const current = await read(key);
      if ((current?.version ?? null) !== base) return { ok: false, current };
      await store.put(key, JSON.stringify(entry));
      return { ok: true };
    },
    async remove(key) { await store.delete(key); },
  };
}

export function durableSyncStore(namespace) {
  const stub = (key) => namespace.get(namespace.idFromName(key));
  const call = async (key, body) => {
    const res = await stub(key).fetch('https://sync-record/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`sync record HTTP ${res.status}`);
    return res.json();
  };
  return {
    atomic: true,
    read: async (key) => (await call(key, { op: 'read' })).current ?? null,
    write: (key, base, entry) => call(key, { op: 'write', base, entry }),
    remove: async (key) => { await call(key, { op: 'delete' }); },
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
    let body;
    try { body = await request.json(); } catch { return Response.json({ error: 'bad request' }, { status: 400 }); }
    const current = (await this.storage.get('record')) ?? null;
    if (body?.op === 'read') return Response.json({ current });
    if (body?.op === 'delete') { await this.storage.deleteAll(); return Response.json({ ok: true }); }
    if (body?.op === 'write' && valid(body.entry) && (body.base === null || typeof body.base === 'string')) {
      if ((current?.version ?? null) !== body.base) return Response.json({ ok: false, current });
      await this.storage.put('record', body.entry);
      return Response.json({ ok: true });
    }
    return Response.json({ error: 'bad request' }, { status: 400 });
  }
}
