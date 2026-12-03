// What SCALVS holds for a signed-in Cumulus ID account, as counts only.
//
//   GET /api/account/summary   (Authorization: Bearer <Cumulus ID access token>)
//     -> { summary: { syncedAt, sync, automations, connectors, audit } }
//
// `sync` is the count of each synced collection (agents, teams, vault, runs, forecasts), or null
// when the account has no synced copy yet. `automations` is the automations summary and `connectors`
// the connections summary (both counts only). `audit` is the number of connector audit entries kept.
// No names, tasks, memories, tokens or outputs are returned. This is what the account-deletion page
// describes, so a person can see what is held. It changes nothing: deletion is a separate step.
import { loadRecord } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { syncStore } from './_sync-store.js';
import { COLLECTIONS } from '../src/sync-doc.js';
import { recordKey, readRecord } from './sync.js';
import { loadAutomations, summarizeAutomations } from './automations.js';
import { summarizeConnectors } from './connectors.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

/** Per-collection counts for a readable sync copy (null when there is none). */
export function syncCounts(doc) {
  if (!doc || typeof doc !== 'object') return null;
  return Object.fromEntries(COLLECTIONS.map((c) => [c, Array.isArray(doc[c]) ? doc[c].length : 0]));
}

/** The /api/account/summary handler. Options are for tests; production reads process.env. */
export function createAccountHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const auth = request.headers.get('authorization') || '';
    const cid = /^Bearer\s+/i.test(auth) ? await check(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null) : null;
    if (!cid) return json({ error: 'Sign in with Cumulus ID to see your account data.' }, 401);
    if (request.method !== 'GET') return json({ error: 'Method Not Allowed' }, 405);

    const owner = `cid:${cid}`;
    const { entry, doc } = await readRecord(env, syncStore(env), await recordKey(cid));
    const connectorRecord = await loadRecord(env, owner);
    const automations = await loadAutomations(env, owner);
    return json({
      summary: {
        syncedAt: doc && typeof entry?.updatedAt === 'number' ? entry.updatedAt : null,
        sync: syncCounts(doc),
        automations: summarizeAutomations(automations),
        connectors: summarizeConnectors(connectorRecord),
        audit: Array.isArray(connectorRecord.audit) ? connectorRecord.audit.length : 0,
      },
    });
  };
}

let shared;
const handler = (request, env) => (shared ??= createAccountHandler())(request, env);
export const GET = handler;
