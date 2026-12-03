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

// Sign-in hint (store rule: Google and Apple live inside Cumulus ID, never app-local SDK logins).
// Names only the providers the issuer's GET /api/auth/providers actually returns; never hard-coded.
const PROVIDER_LABELS = { google: 'Google', apple: 'Apple' };

export function issuerOrigin(doc = typeof document !== 'undefined' ? document : null) {
  const bar = doc?.querySelector?.('script[data-client][src*="cumulus-bar"]');
  const raw = bar?.dataset?.issuer || bar?.dataset?.id || 'https://id.cumuluscloud.app';
  return String(raw).replace(/\/+$/, '');
}

/** ['Google', 'Apple'] (only those the issuer offers), or [] when unreachable or neither is on. */
export async function socialProviders({ issuer = issuerOrigin(), fetch: fetchFn = globalThis.fetch } = {}) {
  try {
    const res = await fetchFn(`${issuer}/api/auth/providers`, { headers: { accept: 'application/json' } });
    if (!res.ok) return [];
    const body = await res.json();
    const list = Array.isArray(body) ? body : Array.isArray(body?.providers) ? body.providers : [];
    const ids = list.map((p) => String(typeof p === 'string' ? p : p?.id || p?.name || '').toLowerCase());
    return Object.keys(PROVIDER_LABELS).filter((k) => ids.includes(k)).map((k) => PROVIDER_LABELS[k]);
  } catch { return []; }
}

/** "Use your Cumulus ID, Google or Apple account" built only from what is offered. */
export function signInHint(providers = []) {
  const names = ['Cumulus ID', ...providers];
  return `Use your ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]} account.`;
}
