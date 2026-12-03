// Which social sign-in buttons an app may show next to "Sign in with Cumulus ID".
// Store rules (section 1): show only the providers that GET <issuer origin>/api/auth/providers returns,
// never hard-code one as available, and on iOS/macOS offer Sign in with Apple wherever Google is offered
// (App Store Guideline 4.8). No DOM here: the sign-in screen decides how to draw the buttons.

export const KNOWN_PROVIDERS = ['google', 'apple'];

// Accepts the response in the shapes a provider list usually takes: an array of ids, an array of objects
// with an id, or an object with a `providers` array. Anything else gives an empty list (buttons stay hidden).
export function parseProviders(body) {
  const list = Array.isArray(body) ? body : (body && Array.isArray(body.providers) ? body.providers : null);
  if (!list) return [];
  const ids = list.map((p) => (typeof p === 'string' ? p : (p && typeof p === 'object' ? p.id : null)));
  return [...new Set(ids.filter((id) => KNOWN_PROVIDERS.includes(id)))];
}

// Give the issuer a bounded time to answer, so a hung request can never hold up the sign-in screen.
export const PROVIDERS_TIMEOUT_MS = 5000;

// Fetch the provider list from the Cumulus ID issuer. Any failure (network, timeout, non-200, bad JSON)
// gives [], so the app falls back to "Sign in with Cumulus ID" alone.
export async function loadSignInProviders(issuerOrigin, fetchImpl = fetch, timeoutMs = PROVIDERS_TIMEOUT_MS) {
  let origin;
  try { origin = new URL(issuerOrigin).origin; } catch { return []; }
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await fetchImpl(`${origin}/api/auth/providers`, { headers: { accept: 'application/json' }, signal });
    if (!res || !res.ok) return [];
    return parseProviders(await res.json());
  } catch {
    return [];
  }
}

export const DEFAULT_ISSUER = 'https://id.cumuluscloud.app';

// The sentence that names the sign-in options on the sign-in prompt (store rules section 1). It names only
// the providers the issuer offers for this platform, so it never claims a provider that is not there.
// Before the list has loaded (`providers` null), it names no provider.
export function signInHint(providers = null, platform = 'web') {
  if (!providers) return 'Use your Cumulus ID account.';
  const { google, apple } = socialButtonsFor({ providers, platform });
  const names = [...(google ? ['Google'] : []), ...(apple ? ['Apple'] : [])];
  if (names.length === 0) return 'Use your Cumulus ID account.';
  if (names.length === 1) return `Use your Cumulus ID or ${names[0]} account.`;
  return `Use your Cumulus ID, ${names[0]} or ${names[1]} account.`;
}

// Which platform this copy of the app runs on, for the provider rules above. The Capacitor shell reports
// 'ios' or 'android' (anything else is 'web'); the desktop shell exposes `scalvsDesktop.platform`, where
// 'darwin' is macOS. `win` is injectable so the mapping can be tested without a browser.
export function appPlatform(win = globalThis) {
  const cap = win?.Capacitor;
  if (cap && typeof cap.getPlatform === 'function') {
    const p = cap.getPlatform();
    if (p === 'ios' || p === 'android') return p;
  }
  if (win?.scalvsDesktop?.platform === 'darwin') return 'macos';
  return 'web';
}

// Decide which social buttons to show. `platform` is 'web', 'android', 'ios' or 'macos'.
// Google is hidden on Apple platforms unless Sign in with Apple is also available, so the iOS/macOS app
// never offers Google alone.
export function socialButtonsFor({ providers = [], platform = 'web' } = {}) {
  const offered = new Set(parseProviders(providers));
  const applePlatform = platform === 'ios' || platform === 'macos';
  const apple = offered.has('apple');
  let google = offered.has('google');
  if (applePlatform && google && !apple) google = false;
  return { google, apple };
}
