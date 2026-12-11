// Who owns a connector record: the signed-in Cumulus ID when the request carries its access token
// (Authorization: Bearer), so connected apps follow the person to every device; otherwise this
// browser's HttpOnly session cookie, as before. Owner ids are "cid:<cid>" or the 43-character
// cookie id, and both are hashed before they become storage keys, so they can't collide.
import { readSession } from './_vault.js';
import { actingFor } from './_internal.js';
import { createCidVerifier } from './scalvs-agent.js';

let verifier = null;
/** Tests swap the Cumulus ID check; production verifies against the issuer (CID_ISSUER). */
export function useCidVerifier(fn) { verifier = fn; }
const verify = (env) => (verifier ??= createCidVerifier({ issuer: env?.CID_ISSUER || (typeof process !== 'undefined' ? process.env?.CID_ISSUER : undefined) || undefined }));

/**
 * { owner, sid, cid } for a request. `owner` is null when a token was sent but isn't valid
 * (expired or revoked): callers answer 401 rather than falling back to the cookie's record.
 */
export async function ownerOf(request, env, sid = readSession(request)) {
  // A scheduled automation's own run acts for the account that owns it (api/automations.js).
  const internal = actingFor(request);
  if (internal) return { owner: internal, sid: null, cid: internal.replace(/^cid:/, '') };
  const auth = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S/i.test(auth)) return { owner: sid, sid, cid: null };
  const cid = await verify(env)(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null);
  return { owner: cid ? `cid:${cid}` : null, sid, cid };
}
