// Cross-device sync for a signed-in Cumulus://ID: the person's agents, teams and Context Vault
// follow them to every browser, desktop and phone app where they sign in.
//
//   GET  /api/sync                        -> { doc, version, epoch, updatedAt }   (doc and version null before the first save)
//   POST /api/sync { doc, base }          -> { doc, version, updatedAt }   or 409 { doc, version, updatedAt }
//
// Both need a Cumulus://ID access token (Authorization: Bearer <token>), verified like
// /api/openclaw (JWKS + userinfo); the verified `sub` owns the record. Records live in Workers
// KV (binding CONNECT) under sha256(cid), sealed with AES-GCM (CONNECT_SECRET), so neither the key
// nor the value exposes the cid or the content. A save must name the version it was based on
// (null for none); if another device saved first the server answers 409 with the current copy to merge.
//
// Known limit: KV has no compare-and-set, and reads can be up to a minute stale between locations, so
// two saves landing at nearly the same moment from different regions can both pass the check and the
// later one wins. A Durable Object per account as the single writer would close that gap.
//
// Only settings people make are synced. Runs, the simulated wallet, plan and billing are not:
// the plan comes from the Cumulus ID entitlement, and the prototype wallet stays per browser.
import { kv, seal, open, sha256, randomId } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { sanitizeDoc, MAX_BYTES } from '../src/sync-doc.js';

export { sanitizeDoc, MAX_BYTES };

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
});

const recordKey = async (cid) => `sync:${await sha256(`cid:${cid}`)}`;

async function readRecord(env, cid) {
  const raw = await kv(env).get(await recordKey(cid));
  if (!raw) return null;
  try { return await open(env, raw); } catch { return null; }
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

    const current = await readRecord(env, cid);
    const version = typeof current?.version === 'string' ? current.version : null;
    const epoch = typeof current?.epoch === 'string' ? current.epoch : null;
    if (request.method === 'GET') {
      return json(current ? { doc: current.doc, version, epoch, updatedAt: current.updatedAt } : { doc: null, version: null, epoch: null, updatedAt: null });
    }
    if (request.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);

    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'Too much to sync. Remove some agents or memories.' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'Send JSON.' }, 400); }
    if (!body || !('base' in body) || (body.base !== null && typeof body.base !== 'string')) return json({ error: 'base is required (the version this copy was built on, or null).' }, 400);
    if (body.base !== version) return json({ error: 'Changed on another device.', doc: current?.doc ?? null, version, epoch, updatedAt: current?.updatedAt ?? null }, 409);

    // A fresh random version per save, so a record that is lost and started again can never be mistaken
    // for the copy a device last saw. The epoch names the record itself (kept across saves): a device
    // only merges against its last copy within the same epoch.
    const record = { doc: sanitizeDoc(body.doc), version: randomId(12), epoch: epoch || randomId(12), updatedAt: Date.now() };
    await kv(env).put(await recordKey(cid), await seal(env, record));
    return json({ version: record.version, epoch: record.epoch, updatedAt: record.updatedAt, doc: record.doc });
  };
}

let shared;
const handler = (request, env) => (shared ??= createSyncHandler())(request, env);
export const GET = handler;
export const POST = handler;
