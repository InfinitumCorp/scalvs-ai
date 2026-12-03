// Delete account (Apple 5.1.1(v), Google Play account deletion): DELETE /api/account with
//   Authorization: Bearer <Cumulus ID access token>   and body {"confirm":"delete"}
// erases everything SCALVS.ai keeps for that Cumulus ID: the synced agents, teams and Context Vault,
// the connected apps (tokens and audit trail), and every automation with its webhook and run history.
// The Cumulus ID itself belongs to Cumulus ID (id.cumuluscloud.app); the app then sends the person
// there to close it (src/views/account.js). Run history kept on the device is cleared by the app.
import { kv, sha256 } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { syncStore } from './_sync-store.js';
import { recordKey } from './sync.js';
import { deleteOwner } from './automations.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export function createAccountHandler({ env: baseEnv = typeof process !== 'undefined' ? process.env : {}, verify } = {}) {
  let check = verify;
  return async function handle(request, env = baseEnv) {
    if (request.method !== 'DELETE') return json({ error: 'Method Not Allowed' }, 405);
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused' }, 403);
    check ??= createCidVerifier({ issuer: env?.CID_ISSUER || baseEnv?.CID_ISSUER || undefined });
    const auth = request.headers.get('authorization') || '';
    const cid = /^Bearer\s+\S/i.test(auth) ? await check(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null) : null;
    if (!cid) return json({ error: 'Sign in with Cumulus ID to delete your account data.' }, 401);
    let body = null;
    try { body = JSON.parse((await request.text()) || 'null'); } catch { /* checked below */ }
    if (body?.confirm !== 'delete') return json({ error: 'Send {"confirm":"delete"} to confirm.' }, 400);

    const owner = `cid:${cid}`;
    const store = syncStore(env);
    await store.remove(await recordKey(cid));
    await kv(env).delete(`sess:${await sha256(owner)}`);
    const automations = await deleteOwner(env, owner);
    return json({ deleted: true, automations });
  };
}

let shared;
export const DELETE = (request, env) => (shared ??= createAccountHandler())(request, env);
