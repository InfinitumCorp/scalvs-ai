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
/** The bundled offline page (file:// URL of `file`, any query): the only local page the window may show. */
const isLocalPage = (url, file) => {
  try {
    const u = new URL(url);
    const want = new URL(require('node:url').pathToFileURL(file).href);
    return u.protocol === 'file:' && decodeURIComponent(u.pathname).toLowerCase() === decodeURIComponent(want.pathname).toLowerCase();
  } catch { return false; }
};
const GRANTED = new Set(['media', 'clipboard-sanitized-write']);
/** Permission request answer: only the microphone and clipboard writes, and only when both the page
 * and the frame that asks are scalvs.app (an embedded third-party frame on a scalvs.app page gets nothing). */
const mayGrant = (permission, pageUrl, details) => GRANTED.has(permission) && isAllowed(pageUrl)
  && isAllowed(details?.requestingUrl || pageUrl);
module.exports = { isAllowed, opensInApp, isLocalPage, mayGrant };
