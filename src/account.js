// Delete account (store rule: Apple 5.1.1(v), Google Play). Erases what SCALVS.ai keeps on the
// server for the signed-in Cumulus ID (DELETE /api/account), then this device's copy. The Cumulus ID
// itself is closed at Cumulus ID, one step further (CUMULUS_ID_ACCOUNT_URL).
export const CUMULUS_ID_ACCOUNT_URL = 'https://id.cumuluscloud.app/account';

export async function deleteServerData({ token, fetch: fetchFn = globalThis.fetch } = {}) {
  if (!token) throw new Error('Sign in with Cumulus ID first.');
  const res = await fetchFn('/api/account', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: 'delete' }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Could not delete the account data (${res.status}).`);
  return body;
}

/** Everything this app keeps in the browser/webview: all `scalvs.*` keys (state, sync copy, plug-ins). */
export function wipeLocal(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return 0;
  const keys = [];
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith('scalvs.')) keys.push(k); }
  keys.forEach((k) => storage.removeItem(k));
  return keys.length;
}
