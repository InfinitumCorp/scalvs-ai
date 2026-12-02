// HRVST usage hook. public/hrvst-boot.js starts the official collector and sets window.SCALVS_USAGE;
// it runs after this module, so actions before that wait here (at most 20). A no-op when HRVST is off.
// Only names and small flags go out: never task text, agent names, ids or answers.

const NAME = /[^a-z0-9_.:-]/g;
const WAITING_MAX = 20;
let waiting = [];

const collector = () => {
  const usage = typeof window !== 'undefined' ? window.SCALVS_USAGE : null;
  return usage && typeof usage.track === 'function' ? usage : null;
};

function send(usage) {
  const list = waiting;
  waiting = [];
  for (const [name, props] of list) {
    try { usage.track(name, props); } catch { /* usage never breaks the app */ }
  }
}

/** Record one action, e.g. track('view.command') or track('run.finish', { status: 'completed' }). */
export function track(name, props) {
  const clean = String(name).toLowerCase().replace(NAME, '_').slice(0, 64);
  waiting.push([clean, props]);
  if (waiting.length > WAITING_MAX) waiting.splice(0, waiting.length - WAITING_MAX);
  const usage = collector();
  if (usage) send(usage);
}

if (typeof window !== 'undefined') {
  window.addEventListener('scalvs-usage', () => { const usage = collector(); if (usage) send(usage); });
}

/** For tests: forget actions still waiting. */
export function resetUsage() { waiting = []; }
