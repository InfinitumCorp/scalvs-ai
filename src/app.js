import './i18n/index.js';
import { getState, update, subscribe, plan, isSeedItem, starterDoc } from './store.js';
import { createSync } from './sync.js';
import { esc, toast } from './ui.js';
import { readReturn, cidToken, loadEntitlement, planFromEntitlement, hasAccountPlan, dropAccountPlan } from './billing.js';
import { checkLive, recoverInterrupted, clearFinished } from './runner.js';
import * as command from './views/command.js';
import * as studio from './views/studio.js';
import * as connect from './views/connect.js';
import * as earnings from './views/earnings.js';
import * as forecast from './views/forecast.js';
import * as automations from './views/automations.js';
import * as shared from './views/shared.js';
import * as search from './views/search.js';
import { checkForecastLive, resumeForecasts } from './forecaster.js';
import { retryRemovals } from './agent-schedule.js';
import './firm/firm-suite.js'; // FIRM Suite embed (<firm-suite>), canonical copy from infinitum-nexus

const ROUTES = { command, search, studio, connect, forecast, earnings, automations, shared };
const main = document.getElementById('main');
let current = null;
let root = null;

function routeName() {
  const name = location.hash.replace(/^#\/?/, '').split('?')[0];
  return Object.hasOwn(ROUTES, name) ? name : 'command'; // own views only: "#/constructor" is not a view
}

function renderView() {
  // Keep focus and caret in text fields across re-renders.
  const active = document.activeElement;
  const key = active && root?.contains(active) && active.name ? active.name : null;
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;

  root.innerHTML = ROUTES[current].render();

  if (key) {
    const el = root.querySelector(`[name="${key}"]`);
    if (el) { el.focus(); if (sel && el.setSelectionRange) try { el.setSelectionRange(...sel); } catch { /* noop */ } }
  }
  renderNav();
}

const STATUS_DOT = { running: 'Running', awaiting_approval: 'Needs approval', failed: 'Failed' };

function renderNav() {
  const s = getState();
  const runId = new URLSearchParams(location.hash.split('?')[1] || '').get('run');
  document.querySelectorAll('[data-route]').forEach((a) => {
    const on = a.dataset.route === current || (a.dataset.route === 'new' && current === 'command' && !runId);
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const forecasting = s.forecasts.some((f) => f.job.status === 'running');
  document.getElementById('forecast-badge').hidden = !forecasting;

  // ChatGPT-style history: one line per task, newest first.
  const list = document.getElementById('recent-list');
  list.innerHTML = s.runs.slice(0, 30).map((r) => {
    const flag = Object.hasOwn(STATUS_DOT, r.status) ? STATUS_DOT[r.status] : '';
    const on = r.id === runId && current === 'command';
    return `<li><a href="#/command?run=${esc(r.id)}" class="${on ? 'active' : ''}" ${on ? 'aria-current="page"' : ''} title="${esc(r.task)}">
      <span class="recent-title" translate="no">${esc(r.task)}</span>${flag ? `<span class="dot-badge ${r.status}" role="img" aria-label="${flag}"></span>` : ''}</a></li>`;
  }).join('') || '<li class="muted tiny recent-empty">Your tasks will appear here.</li>';

  document.getElementById('clear-recent').hidden = !s.runs.some((r) => !['running', 'awaiting_approval'].includes(r.status));
  const left = Math.max(0, plan().credits - s.wallet.creditsUsed);
  document.getElementById('plan-label').textContent = `${plan().label} plan · ${left} credits left`;
}

function navigate() {
  const next = routeName();
  if (next !== current || !root) {
    current = next;
    root = document.createElement('div');
    root.className = `view view-${current}`;
    main.replaceChildren(root);
    ROUTES[current].bind(root, renderView);
    window.scrollTo(0, 0);
  }
  document.body.classList.remove('nav-open');
  renderView();
}

window.addEventListener('hashchange', navigate);
subscribe(() => renderView());

document.getElementById('menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
document.getElementById('clear-recent').addEventListener('click', () => {
  const open = new URLSearchParams(location.hash.split('?')[1] || '').get('run');
  clearFinished();
  if (open && !getState().runs.some((r) => r.id === open)) location.hash = '#/command';
});
document.getElementById('scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));

// Back from Stripe Checkout or the billing portal (?billing=success|cancelled): open Plans and say what happened.
const billingReturn = readReturn(location.search);
if (billingReturn || location.search.includes('session_id=')) {
  history.replaceState(null, '', `${location.pathname}#/earnings`);
  if (billingReturn === 'success') toast('Payment complete. Your plan will update in a moment.');
  else if (billingReturn === 'cancelled') toast('Checkout cancelled. No charge was made.');
}

// Older builds kept a billing-org API key in this browser. Plans now follow the Cumulus ID, so drop it.
if (getState().billing?.apiKey) update((st) => { st.billing = null; });

// The paid plan comes from the revenue API for the signed-in Cumulus ID, not from this browser.
let refreshedFor = null;
async function refreshPlan(attempts = 1) {
  const token = cidToken();
  if (!token || token === refreshedFor) return;
  refreshedFor = token;
  for (let i = 0; i < attempts; i++) {
    try {
      const ent = await loadEntitlement({ token });
      // Signed out or switched account while this was loading: that account's plan is not this one's.
      if (cidToken() !== token) return;
      const next = planFromEntitlement(ent);
      update((st) => {
        st.billing = { ...(st.billing || {}), entitlement: ent && { plan: ent.plan, status: ent.status, seats: ent.seats } };
        if (next !== st.plan) { st.plan = next; if (next !== 'free') st.wallet.adsOptIn = false; }
      });
      if (next !== 'free' || i === attempts - 1) return;
    } catch { if (refreshedFor === token) refreshedFor = null; return; /* offline or API down: keep the last known plan */ }
    await new Promise((r) => setTimeout(r, 2000)); // the Stripe webhook may land a moment after the redirect
  }
}
const planAttempts = billingReturn === 'success' ? 5 : 1;
// cumulus-id.js announces sign-in and sign-out; it may run before or after this module.
// Agents, teams and the Context Vault follow the Cumulus ID across devices (api/sync.js).
const sync = createSync({ getState, update, subscribe, token: cidToken, isSeed: isSeedItem, starter: starterDoc, onSwitch: search.forgetSearches });
// Automations and Connectors load the account's records when opened. After a reload that is before
// cumulus-bar.js has said who is signed in, so they load again once it has (and after signing out).
let wasSignedIn = Boolean(cidToken());
function reloadAccountView() {
  const signedIn = Boolean(cidToken());
  if (signedIn === wasSignedIn) return;
  wasSignedIn = signedIn;
  if (current !== 'automations' && current !== 'connect') return;
  root = null;
  navigate();
}
// Deleted agents whose schedule removal failed (offline): their server automations must stop.
// After a pull, so an agent the account still has (its delete never synced) is not unscheduled.
const retryScheduleRemovals = () => { retryRemovals(getState().agents.map((a) => a.id)).catch(() => {}); };
const retryAfter = (p) => { Promise.resolve(p).then(retryScheduleRemovals, retryScheduleRemovals); };
window.addEventListener('cumulus-id', (e) => {
  reloadAccountView();
  if (e.detail) { refreshPlan(planAttempts); retryAfter(sync.pull()); }
  else {
    refreshedFor = null;
    if (hasAccountPlan(getState())) update(dropAccountPlan);
    renderView();
    retryScheduleRemovals();
  }
});
window.addEventListener('online', retryScheduleRemovals);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { sync.flush(); return; }
  sync.maybePull();
  // Work another tab was doing when it was closed.
  recoverInterrupted();
  resumeForecasts();
});
window.addEventListener('pagehide', () => { sync.flush(); });

navigate();
refreshPlan(planAttempts);
retryAfter(cidToken() ? sync.pull() : null);
recoverInterrupted();
checkLive().then(() => renderView());
checkForecastLive().then(() => { resumeForecasts(); renderView(); });

// ---------- Installable app (Chromebook, Windows, Mac): service worker + install button ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* app still works without it */ });
}
let installPrompt = null;
const installBtn = document.getElementById('install-btn');
const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  if (installBtn && !standalone()) installBtn.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  if (installBtn) installBtn.hidden = true;
  toast('SCALVS.ai is installed. Open it from your apps.');
});
installBtn?.addEventListener('click', async () => {
  if (!installPrompt) { toast('Use your browser menu: Install SCALVS.ai'); return; }
  installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice.catch(() => ({ outcome: 'dismissed' }));
  if (outcome === 'accepted') installBtn.hidden = true;
  installPrompt = null;
});
