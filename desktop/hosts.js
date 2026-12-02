// Which URLs the SCALVS.ai desktop window opens itself. scalvs.app runs in the window; the Cumulus ID
// issuer and its Russia mirror open there too, for sign-in only, so "Sign in" and "Create a Cumulus
// ID" return to the app signed in. Everything else opens in the system browser.
const ALLOWED = new Set(['scalvs.app', 'www.scalvs.app']);
const SIGN_IN = new Set(['id.cumuluscloud.app', 'ru.id.cumuluscloud.app']);
const hostOf = (url) => { try { const u = new URL(url); return u.protocol === 'https:' ? u.hostname : null; } catch { return null; } };
/** scalvs.app itself: the only origin that may ask for permissions (the microphone). */
const isAllowed = (url) => ALLOWED.has(hostOf(url));
/** Pages that stay inside the window. */
const opensInApp = (url) => isAllowed(url) || SIGN_IN.has(hostOf(url));
module.exports = { isAllowed, opensInApp };
