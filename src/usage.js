// HRVST usage hook. public/hrvst-boot.js starts the official collector and sets window.SCALVS_USAGE;
// it runs after this module, so calls before that wait here (at most 20). A no-op when HRVST is off.
// Only names and small flags go out: never task text, search queries, agent names, ids or answers.

const NAME = /[^a-z0-9_.:-]/g;
const WAITING_MAX = 20;
const HELPERS = new Set(['track', 'screen', 'feature']);
let waiting = [];

const collector = () => {
  const usage = typeof window !== 'undefined' ? window.SCALVS_USAGE : null;
  return usage && typeof usage.track === 'function' ? usage : null;
};

function send(usage) {
  const list = waiting;
  waiting = [];
  for (const [method, args] of list) {
    try {
      if (typeof usage[method] === 'function') usage[method](...args);
    } catch { /* usage never breaks the app */ }
  }
}

function call(method, args) {
  if (!HELPERS.has(method)) return;
  waiting.push([method, args]);
  if (waiting.length > WAITING_MAX) waiting.splice(0, waiting.length - WAITING_MAX);
  const usage = collector();
  if (usage) send(usage);
}

const clean = (name) => String(name).toLowerCase().replace(NAME, '_').slice(0, 64);

/** Record one action, e.g. track('run.finish', { status: 'completed' }). */
export function track(name, props) { call('track', [clean(name), props]); }

/** A screen was shown (the collector removes ids from the route), e.g. screen('/command', '/studio'). */
export function screen(route, from) { call('screen', from ? [String(route), String(from)] : [String(route)]); }

/** A named feature was used, e.g. feature('skill.summarize'). */
export function feature(name) { call('feature', [clean(name)]); }

if (typeof window !== 'undefined') {
  window.addEventListener('scalvs-usage', () => { const usage = collector(); if (usage) send(usage); });
}

/** For tests: forget calls still waiting. */
export function resetUsage() { waiting = []; }
