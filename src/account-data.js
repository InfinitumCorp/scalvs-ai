// Client side of the account data deletion request (store rules section 2: in-app Delete account).
//
// The server route is POST /api/account/delete (api/account.js). It needs the Cumulus ID access token as
// a bearer token and a body of {"confirm":"DELETE"}. This module only builds and sends that request. It
// does not render anything: the Settings > Account control calls deleteAccountData() after the person
// confirms, and shows the result. The Cumulus ID account itself is not deleted here (it is managed at
// id.cumuluscloud.app).

export const DELETE_CONFIRMATION = 'DELETE';
export const DELETE_ENDPOINT = '/api/account/delete';

/**
 * Asks SCALVS to delete the data it holds for the signed-in Cumulus ID account.
 * Resolves to { ok: true, deleted } on success, or { ok: false, status, error } on any refusal.
 * Never throws on an HTTP error or a network failure; the caller decides what to show.
 */
export async function deleteAccountData({
  token,
  fetch: fetchFn = (...a) => globalThis.fetch(...a),
  endpoint = DELETE_ENDPOINT,
  confirm = DELETE_CONFIRMATION,
} = {}) {
  if (!token) return { ok: false, status: 401, error: 'Sign in with Cumulus ID to delete your account data.' };
  // Refuse to send anything that is not the explicit confirmation, so a stray call cannot wipe data.
  if (confirm !== DELETE_CONFIRMATION) return { ok: false, status: 400, error: 'The deletion needs an explicit confirmation.' };

  let res;
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirm }),
      credentials: 'omit',
    });
  } catch {
    return { ok: false, status: 0, error: 'Could not reach SCALVS.ai. Check your connection and try again.' };
  }

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    return { ok: false, status: res.status, error: typeof body?.error === 'string' ? body.error : 'The deletion did not go through. Try again later.' };
  }
  return { ok: true, deleted: body?.deleted ?? null };
}
