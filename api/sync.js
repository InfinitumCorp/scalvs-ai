// Cross-device sync for a signed-in Cumulus://ID: the person's agents, teams and Context Vault
// follow them to every browser, desktop and phone app where they sign in.
//
//   GET  /api/sync                        -> { doc, version, epoch, updatedAt }   (doc and version null before the first save)
//   POST /api/sync { doc, base }          -> { doc, version, updatedAt }   or 409 { doc, version, updatedAt }
//   After the account was deleted (api/account.js) both add `deleted: true`, with the epoch of the deleted copy:
//   a device that held that copy clears it instead of uploading it again (src/sync.js).
//
// Both need a Cumulus://ID access token (Authorization: Bearer <token>), verified like
// /api/openclaw (JWKS + userinfo); the verified `sub` owns the record. Records are keyed by
// sha256(cid) and the copy is sealed with AES-GCM (CONNECT_SECRET), so neither the key nor the
// value exposes the cid or the content. A save must name the version it was based on
// (null for none); if another device saved first the server answers 409 with the current copy to merge.
//
// Storage (api/_sync-store.js): one SYNC_RECORD Durable Object per account checks the version and
// writes in one step. Without that binding it falls back to KV, whose read-then-write isn't atomic
// across regions (near-simultaneous saves from two regions: the later one wins).
//
// Only settings people make are synced. Runs, the simulated wallet, plan and billing are not:
// the plan comes from the Cumulus ID entitlement, and the prototype wallet stays per browser.
import { seal, open, openWithPrevious, sha256, randomId, unreadableRecord } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { sanitizeDoc, MAX_BYTES } from '../src/sync-doc.js';
import { syncStore } from './_sync-store.js';

export { sanitizeDoc, MAX_BYTES };

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
});

export const recordKey = async (cid) => `sync:${await sha256(`cid:${cid}`)}`;

// Rotation: a copy sealed under CONNECT_SECRET_PREVIOUS still opens here, and the next save re-seals it
// under the current secret. Nothing is rewritten on read.
const openCopy = async (env, sealed) => {
  try { return await open(env, sealed); } catch { return openWithPrevious(env, sealed); }
};

// The stored entry and its readable copy. A copy that can't be opened under either secret throws UNREADABLE:
// it is never read as no copy, because a save from a device would then overwrite the other devices' items
// (same rule as automations and connectors). The handler answers 503 and writes nothing. (Exported for api/account.js.)
export async function readRecord(env, store, key) {
  const entry = await store.read(key);
  if (!entry) return { entry: null, doc: null };
  if (entry.deleted) return { entry, doc: null };
  try { return { entry, doc: sanitizeDoc(await openCopy(env, entry.sealed)) }; } catch { throw unreadableRecord(); }
}

/** The /api/sync handler. Options are for tests; production reads process.env. */
export function createSyncHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    const url = new URL(request.url);
    if (request.method === 'POST') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused' }, 403);
    }
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const auth = request.headers.get('authorization') || '';
    const cid = /^Bearer\s+/i.test(auth) ? await check(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null) : null;
    if (!cid) return json({ error: 'Sign in with Cumulus ID to sync.' }, 401);
    if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);

    let body = null;
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > MAX_BYTES) return json({ error: 'Too much to sync. Remove some agents or memories.' }, 413);
      try { body = JSON.parse(text); } catch { return json({ error: 'Send JSON.' }, 400); }
      if (!body || !('base' in body) || (body.base !== null && typeof body.base !== 'string')) return json({ error: 'base is required (the version this copy was built on, or null).' }, 400);
    }

    const store = syncStore(env);
    const key = await recordKey(cid);
    for (let attempt = 0; attempt < 2; attempt++) {
      let read;
      try { read = await readRecord(env, store, key); } catch (e) {
        if (e?.code === 'UNREADABLE') return json({ error: 'Your synced data cannot be opened right now. Nothing was changed. Try again later.' }, 503);
        throw e;
      }
      const { entry, doc } = read;
      // A deleted account (tombstone) has no version, so a save from a device that holds nothing starts over,
      // and a device holding an older copy gets `deleted` back. Its epoch is the one the copy had.
      const deleted = Boolean(entry?.deleted);
      const version = doc ? entry.version : null;
      const epoch = (doc || deleted) && typeof entry.epoch === 'string' ? entry.epoch : null;
      const updatedAt = doc || deleted ? entry.updatedAt ?? null : null;
      const flag = deleted ? { deleted: true } : {};
      if (request.method === 'GET') return json({ doc, version, epoch, updatedAt, ...flag });
      if (body.base !== version) return json({ error: 'Changed on another device.', doc, version, epoch, updatedAt, ...flag }, 409);

      // A fresh random version per save, so a record that is lost and started again can never be mistaken
      // for the copy a device last saw. The epoch names the record itself (kept across saves): a device
      // only merges against its last copy within the same epoch.
      const clean = sanitizeDoc(body.doc);
      const next = { version: randomId(12), epoch: epoch || randomId(12), updatedAt: Date.now(), sealed: await seal(env, clean) };
      // The store saves only if the record is still the one just read (atomic with the Durable Object).
      const done = await store.write(key, entry?.version ?? null, next);
      if (done.ok) return json({ doc: clean, version: next.version, epoch: next.epoch, updatedAt: next.updatedAt });
      // Another save landed in between: answer from the record as it is now.
    }
    return json({ error: 'Changed on another device. Try again.' }, 409);
  };
}

let shared;
const handler = (request, env) => (shared ??= createSyncHandler())(request, env);
export const GET = handler;
export const POST = handler;
