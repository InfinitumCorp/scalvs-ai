// Tiny persistent store. All state lives in the browser (localStorage);
// balances and rewards are simulated — no blockchain, no real tokens.

import { PLANS, TEMPLATES } from './data.js';

const KEY = 'scalvs.state.v1';
const listeners = new Set();
const creditMonth = () => new Date().toISOString().slice(0, 7);

export const uid = (prefix = 'id') => `${prefix}_${Math.random().toString(36).slice(2, 9)}`;

// Starter content every new browser gets. Sync (src/sync.js) leaves untouched copies of these
// behind on a device's first sign-in, so a second browser doesn't add a second Atlas and Quill.
const SEED_AGENTS = [
  { name: 'Atlas', instructions: 'Cite sources inline. Flag anything older than 12 months.' },
  { name: 'Quill', instructions: 'Plain, confident tone. No jargon. Keep drafts under 400 words.' },
];
const SEED_VAULT = [
  'Organization: Infinitum Corporation, Washington, D.C.',
  'Audience: business and government decision-makers.',
];
export function isSeedItem(kind, item) {
  if (kind === 'agents') return SEED_AGENTS.some((a) => a.name === item?.name && a.instructions === item?.instructions);
  if (kind === 'vault') return SEED_VAULT.includes(item?.text);
  return false;
}

function seed() {
  const researcher = TEMPLATES[0];
  const writer = TEMPLATES[1];
  return {
    plan: 'free',
    // Last known billing state for the signed-in Cumulus ID (src/billing.js):
    // { entitlement: { plan, status, seats }, kind: 'business' once switched }.
    billing: null,
    agents: [
      {
        id: uid('agt'), name: 'Atlas', template: researcher.id, role: researcher.role,
        instructions: SEED_AGENTS[0].instructions,
        tools: [...researcher.tools], memory: true, approval: false, schedule: 'none', createdAt: Date.now(),
      },
      {
        id: uid('agt'), name: 'Quill', template: writer.id, role: writer.role,
        instructions: SEED_AGENTS[1].instructions,
        tools: [...writer.tools], memory: true, approval: true, schedule: 'none', createdAt: Date.now(),
      },
    ],
    teams: [],
    runs: [],
    forecasts: [],
    connections: { cumulus: true, cndctr: true, firm: true },
    geoRouting: false,
    vault: [
      { id: uid('mem'), text: SEED_VAULT[0], products: ['SCALVS.ai', '+SPCTR', 'VEIL</>'] },
      { id: uid('mem'), text: SEED_VAULT[1], products: ['SCALVS.ai'] },
    ],
    wallet: {
      creditMonth: creditMonth(),
      creditsUsed: 0,
      activity: 0,
      sclv: 0,
      sclvThisWeek: 0,
      usd: 0,
      adsOptIn: false,
      adsDays: 0,
      datasets: {},
      ledger: [],
    },
  };
}

// A saved copy from an older version (or edited by hand) may lack fields or hold the wrong types;
// a list that isn't one, or a wallet that isn't an object, would stop the app at start.
const LISTS = ['agents', 'teams', 'runs', 'forecasts', 'vault'];
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
// The ReportAgent chat renders m.role / m.content of every message and sends them back as history.
const isChatMsg = (m) => isObj(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
const SCHEDULES = ['none', 'hourly', 'daily', 'weekly'];

export function normalizeSaved(saved, base = seed()) {
  if (!isObj(saved)) return base;
  const out = { ...base, ...saved };
  for (const k of LISTS) if (!Array.isArray(out[k])) out[k] = base[k];
  // Agents, teams and vault entries are walked on every render and run (a.tools.map,
  // tm.agentIds.map, m.products.includes): a non-object entry or a missing list stopped the app.
  const withList = (list, field) => list.filter(isObj)
    .map((x) => (Array.isArray(x[field]) ? x : { ...x, [field]: [] }));
  // A Studio schedule is one of the Studio's choices: a missing or unknown one showed "runs " on the
  // agent card. Tool names are text (the card, runner and Web-search check read them as such).
  out.agents = withList(out.agents, 'tools').map((a) => ({
    ...a,
    tools: a.tools.filter((t) => typeof t === 'string'),
    schedule: SCHEDULES.includes(a.schedule) ? a.schedule : 'none',
  }));
  out.teams = withList(out.teams, 'agentIds');
  // A vault entry is its text (Connect lists it, runs and forecasts send it as context): one
  // without text showed "undefined" there.
  out.vault = withList(out.vault.filter((m) => typeof m?.text === 'string'), 'products');
  // A forecast is driven by its job; one without (older copy, hand edit) would stop the app at start.
  // `asking` was a request in flight when the page closed: nothing is waiting for it any more.
  // A run is its steps (credit reserve, recovery and the run view all walk them).
  // Command, Remember, Forecast-this and sharing read r.task / st.output / st.name as text and
  // r.attached as a list of names: a hand-edited value of another type stopped them (task.slice).
  const text = (v) => (typeof v === 'string' ? v : '');
  out.runs = out.runs.filter((r) => isObj(r) && Array.isArray(r.steps))
    .map((r) => ({
      ...r,
      task: text(r.task),
      ...(r.attached === undefined ? {} : { attached: Array.isArray(r.attached) ? r.attached.filter((a) => typeof a === 'string') : [] }),
      steps: r.steps.filter(isObj).map((st) => ({
        ...st,
        ...(st.name === undefined ? {} : { name: text(st.name) }),
        ...(st.output === undefined ? {} : { output: text(st.output) }),
      })),
    }));
  out.forecasts = out.forecasts.filter((f) => isObj(f) && isObj(f.job))
    .map((f) => ({ ...f, chat: Array.isArray(f.chat) ? f.chat.filter(isChatMsg) : [], asking: false }));
  const wallet = isObj(saved.wallet) ? saved.wallet : {};
  out.wallet = { ...base.wallet, ...wallet };
  // The Earnings table reads t.at / t.note / t.amount from every entry.
  out.wallet.ledger = Array.isArray(out.wallet.ledger) ? out.wallet.ledger.filter(isObj) : [];
  if (!isObj(out.wallet.datasets)) out.wallet.datasets = {};
  if (out.wallet.exchange !== undefined && !isObj(out.wallet.exchange)) delete out.wallet.exchange; // rebuilt on use
  for (const n of ['creditsUsed', 'activity', 'sclv', 'sclvThisWeek', 'usd', 'adsDays']) if (!Number.isFinite(out.wallet[n])) out.wallet[n] = 0;
  if (!isObj(out.connections)) out.connections = base.connections;
  if (typeof out.plan !== 'string' || !Object.hasOwn(PLANS, out.plan)) out.plan = base.plan;
  return out;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalizeSaved(JSON.parse(raw));
  } catch { /* storage unavailable or unreadable: fall back to memory */ }
  return seed();
}

let state = load();

/** Fresh starter agents, teams and vault (new ids), for an account signing in on a browser another account used. */
export function starterDoc() {
  const { agents, teams, vault } = seed();
  return { agents, teams, vault };
}

function write(value) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); return true; } catch { return false; }
}

// A lighter copy for a full localStorage: first without model thinking, then without the oldest
// finished history. It never goes below what account sync keeps (25 runs, 10 forecasts), because a
// synced item missing after a reload would count as deleted on every device.
function lighter(source, runs, forecasts) {
  const newest = (list, keep, active) => {
    let n = 0;
    return (Array.isArray(list) ? list : []).filter((x) => active(x) || n++ < keep);
  };
  return {
    ...source,
    runs: newest(source.runs, runs, (r) => r?.status === 'running' || r?.status === 'awaiting_approval')
      .map((r) => (Array.isArray(r?.steps) ? { ...r, steps: r.steps.map(({ thinking, ...step }) => step) } : r)),
    forecasts: newest(source.forecasts, forecasts, (f) => f?.job?.status === 'running'),
  };
}

function persist() {
  // Without this, a full storage silently stopped saving everything, new agents and credits included.
  if (write(state) || write(lighter(state, Infinity, Infinity))) return;
  write(lighter(state, 25, 10));
}

export const getState = () => {
  const month = creditMonth();
  // Preserve legacy usage when upgrading; start tracking the period from now.
  if (!state.wallet.creditMonth) { state.wallet.creditMonth = month; persist(); }
  else if (state.wallet.creditMonth < month) {
    state.wallet.creditMonth = month;
    state.wallet.creditsUsed = 0;
    persist();
  }
  if (state.geoRouting !== true) state.geoRouting = false;
  return state;
};

export function update(mutator) {
  mutator(state);
  persist();
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function reset() {
  // Keep the billing account and paid plan: resetting prototype data must not orphan a subscription.
  const { billing, plan } = state;
  state = seed();
  if (billing) Object.assign(state, { billing, plan });
  persist();
  listeners.forEach((fn) => fn(state));
}

export const plan = () => PLANS[state.plan];

export function addLedger(entry) {
  state.wallet.ledger.unshift({ id: uid('tx'), at: Date.now(), ...entry });
  state.wallet.ledger = state.wallet.ledger.slice(0, 60);
}

