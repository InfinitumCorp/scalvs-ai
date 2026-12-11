// What cross-device sync carries, shared by the browser (src/sync.js) and the server (api/sync.js),
// so both sides agree byte for byte on what a synced copy looks like. No DOM, no storage.
//
// Synced: agents, teams and the Context Vault, the things people set up, plus recent finished
// runs (text only) and finished forecasts with their ReportAgent chat, newest first within a
// byte budget each. Not synced: running or private runs, running forecasts, images and
// attachments, the simulated wallet, plan and billing (the plan comes from the Cumulus ID
// entitlement).

export const MAX_BYTES = 256 * 1024;
export const LIMITS = { agents: 500, teams: 100, vault: 500, runs: 25, steps: 12, output: 8000, text: 4000, short: 200, tools: 40, members: 20, products: 20 };
export const RUN_BYTES = 96 * 1024;
export const FORECAST_BYTES = 80 * 1024;
const FORECASTS = 10;
const HISTORY_MARGIN = 8 * 1024; // JSON framing, the `base` field and the request wrapper
const FORECAST_MAX = 40 * 1024; // one forecast whose job alone is larger than this stays on its device
export const COLLECTIONS = ['agents', 'teams', 'vault', 'runs', 'forecasts'];
const FINISHED = new Set(['completed', 'failed', 'stopped', 'rejected']);
const STEP_STATUS = new Set(['queued', 'running', 'done', 'failed', 'stopped', 'rejected', 'awaiting_approval']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// RegExp.test turns undefined into "undefined" (and 123 into "123"): an id must really be a string.
const ID = { test: (v) => typeof v === 'string' && ID_RE.test(v) };
const SCHEDULES = new Set(['none', 'hourly', 'daily', 'weekly']);

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const strList = (v, max, each = LIMITS.short) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((x) => x.slice(0, each)) : []);

function agent(a) {
  if (!a || typeof a !== 'object' || !ID.test(a.id)) return null;
  return {
    id: a.id,
    name: str(a.name, LIMITS.short) || 'Agent',
    template: str(a.template, 64),
    role: str(a.role, LIMITS.short),
    instructions: str(a.instructions, LIMITS.text),
    tools: strList(a.tools, LIMITS.tools),
    memory: a.memory !== false,
    approval: a.approval === true,
    schedule: SCHEDULES.has(a.schedule) ? a.schedule : 'none',
    createdAt: Number.isFinite(a.createdAt) && a.createdAt > 0 ? Math.floor(a.createdAt) : 0,
  };
}

// Members keep their order, and ids of deleted agents stay (the Studio shows them as "deleted").
function team(t) {
  if (!t || typeof t !== 'object' || !ID.test(t.id)) return null;
  const members = strList(t.agentIds, LIMITS.members, 64).filter((id) => ID.test(id));
  return members.length ? { id: t.id, name: str(t.name, LIMITS.short) || 'Team', agentIds: members } : null;
}

function memory(m) {
  if (!m || typeof m !== 'object' || !ID.test(m.id)) return null;
  const text = str(m.text, LIMITS.text).trim();
  return text ? { id: m.id, text, products: strList(m.products, LIMITS.products) } : null;
}

const time = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Finished, non-private runs only; running ones sync once they finish. */
export const isSyncedRun = (r) => Boolean(r && typeof r === 'object' && FINISHED.has(r.status) && !r.private);

function run(r) {
  if (!isSyncedRun(r) || !ID.test(r.id) || !Array.isArray(r.steps)) return null;
  const list = r.steps.slice(0, LIMITS.steps).filter((x) => x && typeof x === 'object');
  // Each run stays under ~24 KB of text whatever its step count, so one long team run can't fill
  // the history budget by itself.
  const per = Math.min(LIMITS.output, Math.floor(20000 / Math.max(1, list.length)));
  const steps = list.map((x) => ({
    agentId: str(x.agentId, 64),
    name: str(x.name, LIMITS.short) || 'Agent',
    status: STEP_STATUS.has(x.status) ? x.status : 'done',
    output: str(x.output, per),
    mode: typeof x.mode === 'string' ? x.mode.slice(0, 32) : null,
  }));
  if (!steps.length) return null;
  const out = {
    id: r.id,
    title: str(r.title, LIMITS.short),
    task: str(r.task, LIMITS.text),
    status: r.status,
    createdAt: time(r.createdAt),
    finishedAt: time(r.finishedAt),
    current: Number.isInteger(r.current) && r.current >= 0 ? Math.min(r.current, steps.length) : steps.length,
    steps,
    attached: strList(r.attached, 10),
  };
  for (const k of ['kind', 'skill', 'error']) if (typeof r[k] === 'string' && r[k]) out[k] = r[k].slice(0, k === 'error' ? 500 : 64);
  if (typeof r.parentId === 'string' && ID.test(r.parentId)) out.parentId = r.parentId;
  if (typeof r.verified === 'boolean') out.verified = r.verified;
  return out;
}

/** Finished forecasts only; a running one syncs once it finishes. */
export const isSyncedForecast = (f) => Boolean(f && typeof f === 'object' && f.job && typeof f.job === 'object' && FINISHED.has(f.job.status));

// The CONJURE job is passed back to /api/forecast for the ReportAgent, so it is kept whole (as
// plain JSON) rather than reshaped; oversized forecasts aren't synced.
function forecast(f) {
  if (!isSyncedForecast(f) || !ID.test(f.id)) return null;
  let job;
  try { job = JSON.parse(JSON.stringify(f.job)); } catch { return null; }
  if (!job || typeof job !== 'object' || Array.isArray(job)) return null;
  if ('progress' in job) job.progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  const chat = (Array.isArray(f.chat) ? f.chat : []).slice(-40)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.slice(0, LIMITS.output) }));
  const out = { id: f.id, createdAt: time(f.createdAt), mode: f.mode === 'live' ? 'live' : 'demo', job, chat };
  // A long chat loses its oldest messages in the synced copy. Leaving the whole forecast out once
  // it grew too big would read as "deleted" and remove it from the account and the other devices.
  while (JSON.stringify(out).length > FORECAST_MAX && out.chat.length) out.chat = out.chat.slice(1);
  return JSON.stringify(out).length <= FORECAST_MAX ? out : null;
}

const SHAPE = { agents: agent, teams: team, vault: memory, runs: run, forecasts: forecast };
const HISTORY = { runs: { max: LIMITS.runs, bytes: RUN_BYTES }, forecasts: { max: FORECASTS, bytes: FORECAST_BYTES } };

const enc = new TextEncoder();
const bytesOf = (v) => enc.encode(JSON.stringify(v)).length;

// Newest first, as many as fit the collection's budget (the same cut on every device and the
// server). An item too big on its own is skipped, not allowed to stop the ones after it.
function budget(list, { max, bytes: limit }) {
  const sorted = [...list].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
  const kept = [];
  let bytes = 0;
  for (const r of sorted) {
    if (kept.length >= max) break;
    const size = bytesOf(r);
    if (bytes + size > limit) continue;
    bytes += size;
    kept.push(r);
  }
  return kept;
}

const uniqueById = (list) => {
  const seen = new Set();
  return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id));
};

/** Keep only the synced fields, with their expected shapes and sizes. Anything else is dropped. */
export function sanitizeDoc(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  const out = {};
  for (const k of COLLECTIONS) {
    if (HISTORY[k]) continue;
    out[k] = uniqueById((Array.isArray(d[k]) ? d[k] : []).slice(0, LIMITS[k]).map(SHAPE[k]));
  }
  // History gets only the room the things people set up leave under MAX_BYTES (with a margin), so
  // a large Studio or vault never makes the whole save too big. Runs first, then forecasts.
  let room = MAX_BYTES - HISTORY_MARGIN - bytesOf(out);
  for (const k of COLLECTIONS) {
    if (!HISTORY[k]) continue;
    const list = Array.isArray(d[k]) ? d[k] : [];
    // Filtered (running, private) before the count limit, so active items don't take slots.
    out[k] = budget(uniqueById(list.map(SHAPE[k])), { max: HISTORY[k].max, bytes: Math.max(0, Math.min(HISTORY[k].bytes, room)) });
    room -= bytesOf(out[k]);
  }
  return out;
}

/** History collections and what decides whether an item of theirs is synced. */
export const SYNCED = { runs: isSyncedRun, forecasts: isSyncedForecast };

/** A stable string for comparing two docs (or two items). */
export const fingerprint = (value) => JSON.stringify(value ?? null);

/**
 * Three-way merge of one device's copy with the server's, by item id. `base` is the copy both
 * last agreed on (null the first time this device syncs with this account).
 *
 * - Changed on one side only: that side wins. Changed on both: the server wins.
 * - Added on either side: kept. Deleted on one side and untouched on the other: deleted.
 * - First sync (no base): the server's copy, plus this device's own items that the server lacks,
 *   except untouched starter items (`isSeed`), so a new browser doesn't add a second Atlas and Quill.
 */
export function mergeDocs(local, server, base = null, { isSeed = () => false } = {}) {
  const L = sanitizeDoc(local);
  const S = sanitizeDoc(server);
  const B = base ? sanitizeDoc(base) : null;
  const out = {};
  const droppedSeeds = new Map(); // starter agents left out below, by id
  for (const k of COLLECTIONS) {
    const byId = (list) => new Map(list.map((x) => [x.id, x]));
    const l = byId(L[k]);
    const b = B ? byId(B[k]) : null;
    const same = (x, y) => fingerprint(x) === fingerprint(y);
    const merged = [];
    for (const s of S[k]) {
      const mine = l.get(s.id);
      const was = b?.get(s.id);
      if (!mine) {
        // Missing here: deleted on this device, unless the server changed it since (or it's new there).
        if (was && same(was, s)) continue;
        merged.push(s);
      } else if (was && same(was, s) && !same(was, mine)) {
        merged.push(mine); // only this device changed it
      } else {
        merged.push(s);
      }
    }
    const onServer = new Set(S[k].map((x) => x.id));
    for (const mine of L[k]) {
      if (onServer.has(mine.id)) continue;
      if (b ? b.has(mine.id) : isSeed(k, mine)) { // deleted on the server / untouched starter item
        if (!b && k === 'agents') droppedSeeds.set(mine.id, mine);
        continue;
      }
      merged.push(mine);
    }
    out[k] = merged;
  }
  // A team made on this device from starter agents points at the ids just left out: point it at the
  // account's own copy of that starter agent, or keep this device's copy when the account has none.
  if (droppedSeeds.size) {
    for (const t of out.teams) {
      t.agentIds = t.agentIds.map((id) => {
        const seedAgent = droppedSeeds.get(id);
        if (!seedAgent) return id;
        const theirs = out.agents.find((a) => a.name === seedAgent.name && isSeed('agents', a));
        if (theirs) return theirs.id;
        if (!out.agents.some((a) => a.id === id)) out.agents.push(seedAgent);
        return id;
      }).filter((id, i, all) => all.indexOf(id) === i);
    }
  }
  // Teams can't point at more agents than exist anywhere; keep ids as the Studio does.
  return sanitizeDoc(out);
}
