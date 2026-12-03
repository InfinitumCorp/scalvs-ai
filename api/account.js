// What SCALVS holds for a signed-in Cumulus ID account.
//
//   GET /api/account/summary   (Authorization: Bearer <Cumulus ID access token>)
//     -> { summary: { syncedAt, sync, automations, connectors, policy, audit } }
//   GET /api/account/export    (same token)
//     -> { export: { exportedAt, sync, automations, connectors, policy, audit } }
//
// Summary: `sync` is the count of each synced collection (agents, teams, vault, runs, forecasts), or null
// when the account has no synced copy yet. `automations` is the automations summary and `connectors` the
// connections summary (both counts only). `policy` is the number of saved tool-policy rules and `audit`
// the number of connector audit entries kept.
// No names, tasks, memories, tokens or outputs are returned. It changes nothing.
//
// Export: the person's own content, for them to take away (store rules: data access). `sync` holds the
// synced collections in full, `automations` each automation without server bookkeeping (runs included),
// `connectors` the apps and tools with their on/off state and custom connector names and URLs, `policy`
// the person's tool policy rules, and `audit` the connector audit trail. Tokens, client secrets and OAuth details are never included. It
// changes nothing: deletion is a separate step.
//
//   POST /api/account/delete   (same token; body {"confirm":"DELETE"})
//     -> { deleted: { sync, automations, connectors } }
// Deletes what SCALVS holds for the account: its synced copy, its automations and its connector record
// (connected-app tokens and the audit trail). It does not delete the Cumulus ID account itself (that is
// managed at id.cumuluscloud.app), and it does not touch this browser's signed-out data.
import { deleteRecord, loadRecord } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { syncStore } from './_sync-store.js';
import { COLLECTIONS } from '../src/sync-doc.js';
import { recordKey, readRecord } from './sync.js';
import { automationOwner, clearAutomations, loadAutomations, publicAutomation, summarizeAutomations } from './automations.js';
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
  const { entry, doc } = await readRecord(env, syncStore(env), await recordKey(cid));
  return {
    entry,
    doc,
    connectorRecord: await loadRecord(env, `cid:${cid}`),
    automations: await loadAutomations(env, await automationOwner(cid)),
  };
}

// An automation list or connector record that cannot be opened (UNREADABLE, see api/_vault.js and
// api/automations.js) answers 503: it is never counted as empty, and the account is not reported as a server error.
const UNREADABLE_MESSAGE = 'Your saved data cannot be opened right now. Try again later.';

/** The /api/account/summary handler. Options are for tests; production reads process.env. */
export function createAccountHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const cid = await signedInCid(request, env, check);
    if (!cid) return json({ error: 'Sign in with Cumulus ID to see your account data.' }, 401);
    if (request.method !== 'GET') return json({ error: 'Method Not Allowed' }, 405);

    let account;
    try { account = await loadAccount(env, cid); } catch (e) {
      if (e?.code === 'UNREADABLE') return json({ error: UNREADABLE_MESSAGE }, 503);
      throw e;
    }
    const { entry, doc, connectorRecord, automations } = account;
    return json({
      summary: {
        syncedAt: doc && typeof entry?.updatedAt === 'number' ? entry.updatedAt : null,
        sync: syncCounts(doc),
        automations: summarizeAutomations(automations),
        connectors: summarizeConnectors(connectorRecord),
        policy: exportPolicy(connectorRecord).length,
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

    let account;
    try { account = await loadAccount(env, cid); } catch (e) {
      if (e?.code === 'UNREADABLE') return json({ error: UNREADABLE_MESSAGE }, 503);
      throw e;
    }
    const { doc, connectorRecord, automations } = account;
    return json({ export: exportAccountData({ doc, automations, connectorRecord }) });
  };
}

/** The /api/account/delete handler. Options are for tests; production reads process.env. */
export function createDeleteHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const cid = await signedInCid(request, env, check);
    if (!cid) return json({ error: 'Sign in with Cumulus ID to delete your account data.' }, 401);
    if (request.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);
    // A deliberate second step: the body must say DELETE, so an accidental POST can't wipe data.
    const body = await request.json().catch(() => null);
    if (body?.confirm !== 'DELETE') return json({ error: 'Send {"confirm":"DELETE"} to delete your SCALVS.ai account data.' }, 400);

    // The synced copy becomes a tombstone (no content), so devices that still hold it clear it on their next sync.
    await syncStore(env).forget(await recordKey(cid));
    await clearAutomations(env, await automationOwner(cid));
    await deleteRecord(env, `cid:${cid}`);
    return json({ deleted: { sync: true, automations: true, connectors: true } });
  };
}

let shared;
const handler = (request, env) => (shared ??= createAccountHandler())(request, env);
export const GET = handler;

let sharedDelete;
/** Worker route for POST /api/account/delete. */
export const deleteAccountData = (request, env) => (sharedDelete ??= createDeleteHandler())(request, env);

let sharedExport;
/** Worker route for GET /api/account/export. */
export const exportAccount = (request, env) => (sharedExport ??= createExportHandler())(request, env);
