// What SCALVS holds for a signed-in Cumulus ID account.
//
//   GET /api/account/summary   (Authorization: Bearer <Cumulus ID access token>)
//     -> { summary: { syncedAt, sync, automations, connectors, audit } }
//   GET /api/account/export    (same token)
//     -> { export: { exportedAt, sync, automations, connectors, policy, audit } }
//
// Summary: `sync` is the count of each synced collection (agents, teams, vault, runs, forecasts), or null
// when the account has no synced copy yet. `automations` is the automations summary and `connectors` the
// connections summary (both counts only). `audit` is the number of connector audit entries kept.
// No names, tasks, memories, tokens or outputs are returned. It changes nothing.
//
// Export: the person's own content, for them to take away (store rules: data access). `sync` holds the
// synced collections in full, `automations` each automation without server bookkeeping (runs included),
// `connectors` the apps and tools with their on/off state and custom connector names and URLs, `policy`
// the person's tool policy rules, and `audit` the connector audit trail. Tokens, client secrets and OAuth details are never included. It
// changes nothing: deletion is a separate step.
import { loadRecord } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { syncStore } from './_sync-store.js';
import { COLLECTIONS } from '../src/sync-doc.js';
import { recordKey, readRecord } from './sync.js';
import { loadAutomations, publicAutomation, summarizeAutomations } from './automations.js';
import { exportConnections, exportPolicy, summarizeConnectors } from './connectors.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

/** Per-collection counts for a readable sync copy (null when there is none). */
export function syncCounts(doc) {
  if (!doc || typeof doc !== 'object') return null;
  return Object.fromEntries(COLLECTIONS.map((c) => [c, Array.isArray(doc[c]) ? doc[c].length : 0]));
}

/** The synced collections in full (null when there is no copy). */
export function syncContent(doc) {
  if (!doc || typeof doc !== 'object') return null;
  return Object.fromEntries(COLLECTIONS.map((c) => [c, Array.isArray(doc[c]) ? doc[c] : []]));
}

/** Everything held for one account, as the person may take it away. Pure: the caller loads the parts. */
export function exportAccountData({ doc, automations, connectorRecord, at = Date.now() }) {
  return {
    exportedAt: at,
    sync: syncContent(doc),
    automations: (Array.isArray(automations) ? automations : []).map(publicAutomation),
    connectors: exportConnections(connectorRecord),
    policy: exportPolicy(connectorRecord),
    audit: Array.isArray(connectorRecord?.audit) ? connectorRecord.audit : [],
  };
}

/** The verified cid for a Bearer token, or null. */
function signedInCid(request, env, check) {
  const auth = request.headers.get('authorization') || '';
  return /^Bearer\s+/i.test(auth) ? check(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null) : null;
}

/** Loads what one account holds: its synced copy, automations and connector record. */
async function loadAccount(env, cid) {
  const owner = `cid:${cid}`;
  const { entry, doc } = await readRecord(env, syncStore(env), await recordKey(cid));
  return {
    entry,
    doc,
    connectorRecord: await loadRecord(env, owner),
    automations: await loadAutomations(env, owner),
  };
}

/** The /api/account/summary handler. Options are for tests; production reads process.env. */
export function createAccountHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const cid = await signedInCid(request, env, check);
    if (!cid) return json({ error: 'Sign in with Cumulus ID to see your account data.' }, 401);
    if (request.method !== 'GET') return json({ error: 'Method Not Allowed' }, 405);

    const { entry, doc, connectorRecord, automations } = await loadAccount(env, cid);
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

/** The /api/account/export handler. Options are for tests; production reads process.env. */
export function createExportHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const cid = await signedInCid(request, env, check);
    if (!cid) return json({ error: 'Sign in with Cumulus ID to export your account data.' }, 401);
    if (request.method !== 'GET') return json({ error: 'Method Not Allowed' }, 405);

    const { doc, connectorRecord, automations } = await loadAccount(env, cid);
    return json({ export: exportAccountData({ doc, automations, connectorRecord }) });
  };
}

let shared;
const handler = (request, env) => (shared ??= createAccountHandler())(request, env);
export const GET = handler;

let sharedExport;
/** Worker route for GET /api/account/export. */
export const exportAccount = (request, env) => (sharedExport ??= createExportHandler())(request, env);
