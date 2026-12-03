// Automations (Grok "Tasks"): agent tasks saved on the server that run on a
// schedule, whether or not the page is open. A Cloudflare cron (wrangler.jsonc
// triggers.crons, every 15 min) calls runDue(); each due automation runs through
// /api/run's own handler (all modes: think, deepsearch, browse) and keeps its
// last 10 results. Three failed runs in a row switch it off (pausedReason says why).
//
//   GET    /api/automations              -> { automations }
//          (?status=active or ?status=paused lists only those switched on or off;
//           ?status=failing lists those switched on with a failed run in a row;
//           ?status=running lists those with a run in progress)
//   GET    /api/automations/summary      -> { summary }   (counts only: total, active, paused, heldByPause, running, failing, runs, failedRuns, nextRun, lastRun)
//   GET    /api/automations/runs         -> { runs }      (newest runs across all automations; ?failed=1 for failed only; ?limit=1..100, default 20; ?since=<epoch ms> for runs from that time on)
//   POST   /api/automations              { name, task, agent, mode, every, hour? } -> { automation }
//   GET    /api/automations/:id          -> { automation }   (one automation, its runs)
//   POST   /api/automations/:id          { enabled } -> { automation }
//          (or any of { name, task, mode, every, hour } to edit it; Studio-scheduled ones are edited in Agent Studio)
//   POST   /api/automations/:id/run      -> { automation }   (runs now)
//   POST   /api/automations/:id/duplicate -> { automation }  (a copy, switched off; no run history)
//   POST   /api/automations/pause        -> { ok, paused, running }  (switches every automation off; deletes and edits nothing; running = runs still finishing)
//   DELETE /api/automations/runs         -> { ok, removed }  (clears run history of every automation; they stay as they are)
//   DELETE /api/automations/:id/runs/:at -> { ok, removed }  (one run, by its start time in ms; 404 if none)
//   DELETE /api/automations/:id          -> { ok }
//   POST   /api/automations/agent/:agentId { schedule, agent, hour? } -> { automation }  (Studio schedule; 'none' removes)
//
// Owner: with a Cumulus ID access token (Authorization: Bearer), the person's cid, so their
// automations follow them to every device; the first signed-in request moves this browser's
// cookie-owned automations over. Without one, the browser's HttpOnly session cookie.

import { kv, open, openWithPrevious, randomId, readSession, seal, sessionCookie, sha256 } from './_vault.js';
import * as run from './run.js';
import { actFor } from './_internal.js';
import { skillById } from '../src/skills.js';
import { createCidVerifier } from './scalvs-agent.js';

const EVERY = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3 };
// Agent Studio schedules -> automation cadence, and the standing task a scheduled agent runs.
const AGENT_EVERY = { hourly: 'hour', daily: 'day', weekly: 'week' };
export const AGENT_TASK = 'Scheduled run. Carry out your standing instructions and report what is new or changed since your last run, briefly.';
const MAX_PER_OWNER = 20;
const INDEX = 'auto:index';
const CURSOR = 'auto:cursor';
// "Run now" waits this long after the automation's last run, so a page can't loop paid model calls.
export const RUN_NOW_COOLDOWN = 60e3;
// Due automations started per cron tick, across all owners (bounds cost per tick).
export const PER_TICK = 10;
// An automation that fails this many runs in a row switches itself off (so a broken one stops
// spending model calls every hour). Switching it on again clears the streak.
export const FAILS_TO_PAUSE = 3;
// A run marked as in progress blocks the cron and "Run now" from starting it again. The mark expires
// after this long, so a run lost to a crashed Worker can't block the automation for good.
export const RUNNING_STALE = 15 * 60e3;
const STATUS_FILTERS = ['active', 'paused', 'failing', 'running'];

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});

// Next run time: hourly from now; daily/weekly at the chosen UTC hour.
export function nextRun(a, from = Date.now()) {
  if (a.every === 'hour') return from + EVERY.hour;
  const d = new Date(from);
  d.setUTCMinutes(0, 0, 0);
  d.setUTCHours(Number.isInteger(a.hour) ? a.hour : 9);
  while (d.getTime() <= from) d.setTime(d.getTime() + EVERY.day);
  if (a.every === 'week') while (d.getTime() - from < EVERY.week - EVERY.day) d.setTime(d.getTime() + EVERY.day);
  return d.getTime();
}

// The dev in-memory KV ignores the 'json' type, so parse here.
async function getJson(env, key) {
  const v = await kv(env).get(key);
  if (!v) return null;
  try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; }
}
// An owner's list is sealed at rest (AES-GCM under CONNECT_SECRET, as the connector vault is): task text
// and run output are personal. A value starting with '[' is the older plain-JSON form; it is still read,
// and the next save seals it. A value that cannot be opened throws UNREADABLE (see below), never an empty list.
async function load(env, owner) {
  const v = await kv(env).get(`auto:${owner}`);
  if (!v) return [];
  if (typeof v !== 'string') return Array.isArray(v) ? v : [];
  let list;
  if (v.startsWith('[')) { try { list = JSON.parse(v); } catch { throw unreadableError(); } }
  else list = await openOwnerList(env, v);
  return Array.isArray(list) ? list : [];
}
/** An automation as the person sees it: the server's bookkeeping (cid, fromBrowser, streaks, marks) removed. */
export function publicAutomation(a) {
  if (!a || typeof a !== 'object') return a;
  const { cid: _c, fromBrowser: _f, failStreak: _s, pausedAll: _pa, ...rest } = a;
  return rest;
}
/** One owner's automations (for api/account.js). */
export const loadAutomations = (env, owner) => load(env, owner);
const save = async (env, owner, list) => kv(env).put(`auto:${owner}`, await seal(env, list));
// A stored list that is present but cannot be opened (CONNECT_SECRET rotated, or a damaged value) must not
// read as empty: a save after that would silently replace the person's automations. So load throws UNREADABLE
// (handle() answers 503; the cron skips the owner). Every save follows a load of the same owner, so none can
// overwrite it. Account deletion removes the key directly (clearAutomations).
// Rotation: while CONNECT_SECRET_PREVIOUS is set, a list sealed under the old secret still opens here, and the
// save that follows it re-seals the list under the current secret. Once every list has been saved again, the
// previous secret can be removed from the environment.
const unreadableError = () => Object.assign(new Error('Saved automations cannot be opened with the current key.'), { code: 'UNREADABLE' });
async function openOwnerList(env, text) {
  try { return await open(env, text); } catch { /* not the current secret: try the previous one */ }
  try { return await openWithPrevious(env, text); } catch { throw unreadableError(); }
}
/** The owner id a signed-in Cumulus ID's automations are stored under (hashed; see cidOwner). */
export const automationOwner = (cid) => sha256(`auto:cid:${cid}`);
/** Deletes an owner's automations (account deletion). Removes the key itself, so an unreadable list goes too. runDue skips an empty list, so the index can stay. */
export const clearAutomations = (env, owner) => kv(env).delete(`auto:${owner}`);
async function addToIndex(env, owner) {
  const idx = (await getJson(env, INDEX)) || [];
  if (!idx.includes(owner)) { idx.push(owner); await kv(env).put(INDEX, JSON.stringify(idx)); }
}

// Owners stay in the index after deleting everything (runDue skips empty lists): removing them
// is a read-modify-write on a KV key whose reads can be stale for a minute, which could leave a
// new automation out of the index for good.

// Write a run's result into the owner's current list, re-read just now, so a delete or a pause
// made while the model was working is kept (and a deleted automation does not come back).
async function storeResult(env, owner, a) {
  const list = await load(env, owner);
  const cur = list.find((x) => x.id === a.id);
  if (!cur) return null;
  Object.assign(cur, { runs: a.runs, lastRun: a.lastRun, next: cur.enabled ? a.next : cur.next, failStreak: a.failStreak || 0 });
  // Auto-paused by this run: only if it is still on (a person who switched it off meanwhile wins).
  if (a.pausedReason && cur.enabled) { cur.enabled = false; cur.pausedReason = a.pausedReason; }
  delete cur.running;
  await save(env, owner, list);
  return cur;
}

async function execute(env, owner, a) {
  // An account's automation runs with that account's connected apps (and their permissions).
  // A run that starts switched on stops making connector writes once it is switched off (pause-all, or
  // by hand) or deleted: the check reads the automation fresh before each write.
  const stillOn = a.enabled === true ? async () => Boolean((await load(env, owner)).find((x) => x?.id === a.id)?.enabled) : undefined;
  const req = actFor(new Request('https://scalvs.internal/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: a.agent, task: a.task, mode: a.mode, personality: a.personality, ...(a.skill ? { skill: a.skill } : {}), stream: false }),
  }), typeof a.cid === 'string' && a.cid ? `cid:${a.cid}` : null, { stillOn });
  let result;
  const began = Date.now();
  try {
    const res = await run.POST(req, env);
    const data = await res.json();
    result = res.ok && data.output ? { at: began, ok: true, output: String(data.output).slice(0, 20000), shots: (data.shots || []).slice(-2) }
      : { at: began, ok: false, error: data.error || `Failed (${res.status})` };
  } catch (e) {
    result = { at: began, ok: false, error: String(e?.message || e).slice(0, 300) };
  }
  // `at` is the start of the run (as the run-history routes describe it); `ms` is how long it took.
  result.ms = Math.max(0, Date.now() - began);
  a.runs = [result, ...(a.runs || []).map(({ shots, ...r }) => r)].slice(0, 10); // screenshots only on the latest run
  a.lastRun = result.at;
  a.next = nextRun(a);
  a.failStreak = result.ok ? 0 : (a.failStreak || 0) + 1;
  if (a.failStreak >= FAILS_TO_PAUSE && a.enabled) {
    a.pausedReason = `Paused after ${FAILS_TO_PAUSE} failed runs in a row. Fix the task or its connected apps, then switch it on again.`;
  }
  return a;
}

const runningNow = (a, at) => Boolean(a?.running) && at - a.running < RUNNING_STALE;

// Serializes read-check-write sections for one owner within this isolate. A read from the store is
// async (and decrypting the sealed list is too), so two requests could otherwise both read "not running"
// before either writes its mark. Across isolates the store alone decides, as before.
const ownerLocks = new Map();
async function withOwnerLock(owner, fn) {
  const prev = ownerLocks.get(owner) || Promise.resolve();
  let release;
  const current = new Promise((r) => { release = r; });
  const tail = prev.then(() => current);
  ownerLocks.set(owner, tail);
  await prev;
  try { return await fn(); } finally {
    release();
    if (ownerLocks.get(owner) === tail) ownerLocks.delete(owner);
  }
}

// The newest runs across one person's automations, newest first, each tagged with its automation.
// Screenshots are left out (they are only kept on an automation's latest run). failedOnly keeps failed
// runs; since (epoch ms) keeps runs that started at or after that time; automationId keeps one
// automation's runs only.
export function recentRuns(list, { failedOnly = false, limit = 20, since = null, automationId = null } = {}) {
  const rows = [];
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || typeof a !== 'object' || !Array.isArray(a.runs)) continue;
    if (automationId && a.id !== automationId) continue;
    for (const r of a.runs) {
      if (!r || typeof r !== 'object' || !Number.isFinite(r.at)) continue;
      if (failedOnly && r.ok !== false) continue;
      if (Number.isFinite(since) && r.at < since) continue;
      rows.push({ automationId: a.id, automationName: a.name, at: r.at, ...(Number.isFinite(r.ms) ? { ms: r.ms } : {}), ok: r.ok === true, ...(r.ok === true ? { output: r.output } : { error: r.error }) });
    }
  }
  return rows.sort((x, y) => y.at - x.at).slice(0, limit);
}

// Counts for one person's automations (no tasks, outputs or ids). "failing" counts switched-on
// automations with a failed run streak; "next" is the earliest due time among switched-on ones.
export function summarizeAutomations(list, at = Date.now()) {
  const items = (Array.isArray(list) ? list : []).filter((a) => a && typeof a === 'object');
  const on = items.filter((a) => a.enabled);
  const dues = on.map((a) => a.next).filter((n) => Number.isFinite(n));
  const lastRuns = items.map((a) => a.lastRun).filter((n) => Number.isFinite(n));
  const runs = items.reduce((sum, a) => sum + (Array.isArray(a.runs) ? a.runs.length : 0), 0);
  const failedRuns = items.reduce((sum, a) => sum + (Array.isArray(a.runs) ? a.runs.filter((r) => r && r.ok === false).length : 0), 0);
  return {
    total: items.length,
    active: on.length,
    paused: items.length - on.length,
    // Switched off by pause-all (not by hand, not after failures): what POST /resume would switch back on.
    heldByPause: items.filter((a) => !a.enabled && a.pausedAll === true).length,
    running: items.filter((a) => runningNow(a, at)).length,
    failing: on.filter((a) => (a.failStreak || 0) > 0).length,
    runs,
    failedRuns,
    nextRun: dues.length ? Math.min(...dues) : null,
    lastRun: lastRuns.length ? Math.max(...lastRuns) : null,
  };
}

// Marks an automation as running, on a fresh read, only if it is still enabled, due and not already
// running. Returns the fresh record, or null when it should not run (deleted, switched off, run
// meanwhile by "Run now", or another tick got there first).
async function markRunning(env, owner, id, at) {
  const list = await load(env, owner);
  const cur = list.find((x) => x?.id === id);
  if (!cur || !cur.enabled || cur.next > at || runningNow(cur, at)) return null;
  cur.running = at;
  await save(env, owner, list);
  return cur;
}

// Cron entry: runs due automations, at most PER_TICK per tick to bound cost. Owners are visited
// round-robin from a saved cursor, so when more are due than fit in one tick the ones left over
// go first next tick instead of the same owners always winning. One owner's broken record never
// stops the others. Returns how many automations ran.
export async function runDue(env, { now = Date.now } = {}) {
  const idx = (await getJson(env, INDEX)) || [];
  if (!idx.length) return 0;
  // The cursor is the owner to start with (an id, not a position, so it survives index changes).
  const start = Math.max(0, idx.indexOf(await kv(env).get(CURSOR)));
  let budget = PER_TICK;
  let resumeAt = idx[start];
  for (let i = 0; i < idx.length && budget > 0; i++) {
    const at = (start + i) % idx.length;
    const owner = idx[at];
    resumeAt = idx[(at + 1) % idx.length];
    try {
      const list = await load(env, owner);
      for (const a of list) {
        if (!a?.enabled || a.next > now() || runningNow(a, now())) continue;
        if (budget <= 0) { resumeAt = owner; break; }
        const cur = await markRunning(env, owner, a.id, now());
        if (!cur) continue;
        budget--;
        await execute(env, owner, cur);
        await storeResult(env, owner, cur);
      }
    } catch (e) {
      console.error('automations: owner skipped', e?.message || e);
    }
  }
  await kv(env).put(CURSOR, String(resumeAt));
  return PER_TICK - budget;
}

function clean(body) {
  const every = EVERY[body?.every] ? body.every : 'day';
  const hour = Number.isInteger(body?.hour) && body.hour >= 0 && body.hour < 24 ? body.hour : 9;
  const agent = body?.agent || {};
  return {
    name: String(body?.name || body?.task || 'Automation').trim().slice(0, 80),
    task: String(body?.task || '').trim().slice(0, 6000),
    mode: ['think', 'deepsearch', 'browse', 'auto'].includes(body?.mode) ? body.mode : 'auto',
    personality: typeof body?.personality === 'string' ? body.personality.slice(0, 20) : '',
    // A /skill from the run it was made from; only known skill ids are kept.
    ...(skillById(body?.skill) ? { skill: skillById(body.skill).id } : {}),
    agent: { name: String(agent.name || 'Agent').slice(0, 80), role: String(agent.role || '').slice(0, 200), instructions: String(agent.instructions || '').slice(0, 2000), tools: Array.isArray(agent.tools) && agent.tools.includes('Web search') ? ['Web search'] : [] },
    every, hour,
  };
}

// Edit an automation's name, task, mode or cadence in place (the enabled flag is separate). Only the
// fields sent change; an invalid value is refused rather than silently replaced.
export const EDITABLE = ['name', 'task', 'mode', 'every', 'hour'];
export function editFields(a, body) {
  const f = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim().slice(0, 80);
    if (!name) return { error: 'Give the automation a name.' };
    f.name = name;
  }
  if (body.task !== undefined) {
    const task = String(body.task).trim().slice(0, 6000);
    if (!task) return { error: 'Describe the task to automate.' };
    f.task = task;
  }
  if (body.mode !== undefined) {
    if (!['think', 'deepsearch', 'browse', 'auto'].includes(body.mode)) return { error: 'Unknown mode.' };
    f.mode = body.mode;
  }
  if (body.every !== undefined) {
    if (!EVERY[body.every]) return { error: 'Choose hour, day or week.' };
    f.every = body.every;
  }
  if (body.hour !== undefined) {
    if (!(Number.isInteger(body.hour) && body.hour >= 0 && body.hour < 24)) return { error: 'Hour must be 0 to 23 (UTC).' };
    f.hour = body.hour;
  }
  return { fields: f };
}

let verifier = null;
/** Tests swap the Cumulus ID check; production verifies against the issuer (CID_ISSUER). */
export function useCidVerifier(fn) { verifier = fn; }
const cidVerifier = (env) => (verifier ??= createCidVerifier({ issuer: env?.CID_ISSUER || (typeof process !== 'undefined' ? process.env?.CID_ISSUER : undefined) || undefined }));

// The signed-in person's list, with this browser's cookie-owned automations moved in once.
async function cidOwner(env, cid, cookieOwner) {
  const owner = await automationOwner(cid);
  const list = await load(env, owner);
  const legacy = await load(env, cookieOwner);
  // Once per browser: after the first move, later signed-out automations stay with the browser (on a
  // shared computer they may be someone else's, and must not land in whoever signs in next).
  const movedKey = `auto-moved:${cookieOwner}`;
  if (legacy.length && !(await kv(env).get(movedKey))) {
    await kv(env).put(movedKey, '1');
    // Move what fits; anything over the account's limit stays with this browser, never dropped.
    // A scheduled agent already in the account keeps the account's automation (no duplicates).
    const have = new Set(list.map((a) => a?.id));
    const agents = new Set(list.map((a) => a?.agentId).filter(Boolean));
    const left = [];
    for (const a of legacy) {
      if (!a || have.has(a.id) || (a.agentId && agents.has(a.agentId))) continue;
      // Moved in from a signed-out browser: may be someone else's on a shared computer, so it runs
      // without the account's connected apps until the person switches it on again themselves.
      if (list.length < MAX_PER_OWNER) { delete a.cid; a.fromBrowser = true; list.push(a); if (a.agentId) agents.add(a.agentId); } else left.push(a);
    }
    if (left.length < legacy.length) {
      await save(env, owner, list);
      await save(env, cookieOwner, left);
      await addToIndex(env, owner);
    }
  }
  return { owner, list };
}

export async function handle(request, env) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e?.code === 'UNREADABLE') return json({ error: 'Your saved automations cannot be opened right now, so nothing was changed. Try again later.' }, 503);
    throw e;
  }
}
async function route(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused' }, 403);
  }
  let sid = readSession(request);
  const setCookie = {};
  if (!sid) { sid = randomId(32); setCookie['set-cookie'] = sessionCookie(sid, request); }
  const cookieOwner = await sha256(`auto:${sid}`);
  const auth = request.headers.get('authorization') || '';
  let owner = cookieOwner;
  let list;
  let cid = null;
  if (/^Bearer\s+\S/i.test(auth)) {
    cid = await cidVerifier(env)(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null);
    if (!cid) return json({ error: 'Your Cumulus ID sign-in expired. Sign in again.' }, 401, setCookie);
    ({ owner, list } = await cidOwner(env, cid, cookieOwner));
  } else {
    list = await load(env, owner);
  }
  // Signed in: the account's automations remember its cid, so their scheduled runs can use the
  // account's connected apps (never set from the request body; clean() drops unknown fields).
  const tag = (l) => { if (cid) for (const x of l) if (x && !x.fromBrowser) x.cid = cid; return l; };
  if (cid && list.some((x) => x && !x.fromBrowser && x.cid !== cid)) await save(env, owner, tag(list));
  const [, , , id, action, runAt] = url.pathname.split('/'); // /api/automations/:id/:action[/:runAt]
  // Server-side bookkeeping (who a run acts for, where it came from) isn't sent to the browser.
  const view = publicAutomation;
  const out = (body, status = 200) => json({
    ...body,
    ...(Array.isArray(body.automations) ? { automations: body.automations.map(view) } : {}),
    ...(body.automation ? { automation: view(body.automation) } : {}),
  }, status, setCookie);

  if (request.method === 'GET') {
    // GET /api/automations/summary -> counts only (switched on/off, running, failing, runs, next and last run).
    if (id === 'summary') return out({ summary: summarizeAutomations(list, Date.now()) });
    // GET /api/automations/runs?failed=1&limit=n -> the newest runs across all of the person's automations.
    if (id === 'runs' && !action) {
      const n = Number(url.searchParams.get('limit'));
      const limit = Number.isInteger(n) && n >= 1 && n <= 100 ? n : 20;
      // ?since=<epoch ms> keeps runs at or after that time; a missing, zero or non-numeric value is ignored.
      const s = Number(url.searchParams.get('since'));
      const since = Number.isFinite(s) && s > 0 ? s : null;
      // ?automation=<id> keeps one automation's runs (an unknown id gives an empty list).
      const automationId = url.searchParams.get('automation') || null;
      return out({ runs: recentRuns(list, { failedOnly: url.searchParams.get('failed') === '1', limit, since, automationId }) });
    }
    // GET /api/automations/:id -> one automation with its recent runs (its own list only).
    if (id) {
      const one = list.find((x) => x?.id === id);
      if (!one) return out({ error: 'Automation not found' }, 404);
      return out({ automation: one });
    }
    // ?status=active (switched on), ?status=paused (switched off, by hand or after failed runs),
    // ?status=failing (switched on, last run(s) failed; same count as the summary's "failing").
    // ?status=running (a run is in progress now; same count as the summary's "running").
    const status = url.searchParams.get('status');
    if (status === null) return out({ automations: list });
    if (!STATUS_FILTERS.includes(status)) return out({ error: 'status must be active, paused, failing or running' }, 400);
    const now = Date.now();
    const keep = {
      active: (x) => Boolean(x?.enabled),
      paused: (x) => !x?.enabled,
      failing: (x) => Boolean(x?.enabled) && (x.failStreak || 0) > 0,
      running: (x) => runningNow(x, now),
    }[status];
    return out({ automations: list.filter(keep) });
  }

  // An Agent Studio agent set to run hourly, daily or weekly: one automation per agent, kept in step
  // with the agent (schedule 'none' removes it).
  if (id === 'agent' && action) {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(action)) return out({ error: 'Unknown agent' }, 400);
    const body = (await request.json().catch(() => null)) || {};
    const every = AGENT_EVERY[body.schedule];
    const at = list.findIndex((x) => x.agentId === action);
    // Any older duplicates for this agent go; the first one is kept and updated.
    const dupes = list.filter((x, i) => x.agentId === action && i !== at);
    if (dupes.length) for (const d of dupes) list.splice(list.indexOf(d), 1);
    if (!every) {
      if (at >= 0) { list.splice(list.findIndex((x) => x.agentId === action), 1); }
      if (at >= 0 || dupes.length) await save(env, owner, tag(list));
      return out({ ok: true, automation: null });
    }
    const a = clean({ ...body, every, task: AGENT_TASK, name: `${String(body.agent?.name || 'Agent').slice(0, 60)} (scheduled)` });
    const i = list.findIndex((x) => x.agentId === action);
    if (i >= 0) {
      const prev = list[i];
      // Editing the agent keeps its run time; only a new cadence picks a new one.
      const changed = prev.every !== a.every;
      const hour = changed ? a.hour : prev.hour;
      list[i] = { ...prev, ...a, hour, agentId: action, next: changed ? nextRun({ ...a, hour }) : prev.next };
      if (cid) delete list[i].fromBrowser; // the person's own Studio agent
    } else {
      if (list.length >= MAX_PER_OWNER) return out({ error: `You can keep up to ${MAX_PER_OWNER} automations. Remove one to schedule this agent.` }, 400);
      list.unshift({ id: randomId(9), ...a, agentId: action, enabled: true, createdAt: Date.now(), next: nextRun(a), runs: [] });
    }
    await save(env, owner, tag(list));
    await addToIndex(env, owner);
    return out({ automation: list.find((x) => x.agentId === action) });
  }

  // DELETE /api/automations/runs clears the run history of every automation the person has. The
  // automations stay as they are (switched on or off, same cadence); only their runs are emptied.
  if (request.method === 'DELETE' && id === 'runs' && !action) {
    let removed = 0;
    for (const x of list) {
      if (!Array.isArray(x?.runs) || !x.runs.length) continue;
      removed += x.runs.length;
      x.runs = [];
    }
    if (removed) await save(env, owner, tag(list));
    return out({ ok: true, removed });
  }

  if (id === 'summary' || (id === 'runs' && !action)) return out({ error: 'Method Not Allowed' }, 405);

  // POST /api/automations/pause -> switches every automation off (one step to stop them all). Runs
  // already in progress finish their reads, but their connector writes stop (see execute); nothing is
  // deleted or edited, and nothing is switched on. The ones switched off here are marked (pausedAll)
  // so resume can switch back exactly those.
  // `running` counts the automations whose run is still going on when this is called (they finish).
  if (id === 'pause' && !action) {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    const now = Date.now();
    let paused = 0;
    let running = 0;
    for (const x of list) {
      if (runningNow(x, now)) running++;
      if (x?.enabled) { x.enabled = false; x.pausedAll = true; paused++; }
    }
    if (paused) await save(env, owner, tag(list));
    return out({ ok: true, paused, running });
  }
  // POST /api/automations/resume -> switches back on only the automations that pause-all switched off.
  // Ones the person turned off by hand stay off. Next run times are recalculated; failure streaks reset.
  if (id === 'resume' && !action) {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    let resumed = 0;
    for (const x of list) {
      if (!x?.pausedAll) continue;
      delete x.pausedAll;
      x.enabled = true;
      x.next = nextRun(x);
      x.failStreak = 0;
      delete x.pausedReason;
      if (cid) delete x.fromBrowser;
      resumed++;
    }
    if (resumed) await save(env, owner, tag(list));
    return out({ ok: true, resumed });
  }

  if (request.method === 'POST' && !id) {
    const body = await request.json().catch(() => null);
    const a = clean(body);
    if (!a.task) return out({ error: 'Describe the task to automate.' }, 400);
    if (list.length >= MAX_PER_OWNER) return out({ error: `You can keep up to ${MAX_PER_OWNER} automations.` }, 400);
    const auto = { id: randomId(9), ...a, enabled: true, createdAt: Date.now(), next: nextRun(a), runs: [] };
    list.unshift(auto);
    await save(env, owner, tag(list));
    await addToIndex(env, owner);
    return out({ automation: auto }, 201);
  }

  const a = list.find((x) => x.id === id);
  if (!a) return out({ error: 'Automation not found' }, 404);

  // DELETE /api/automations/:id/runs/:at removes one run of this automation, by its start time (ms).
  // Other runs and the automation itself are kept; an unknown time gives 404.
  if (request.method === 'DELETE' && action === 'runs' && runAt) {
    const at = Number(runAt);
    const runs = Array.isArray(a.runs) ? a.runs : [];
    const kept = runs.filter((r) => r?.at !== at);
    const removed = runs.length - kept.length;
    if (!Number.isFinite(at) || !removed) return out({ error: 'Run not found' }, 404);
    a.runs = kept;
    await save(env, owner, tag(list));
    return out({ ok: true, removed });
  }
  // DELETE /api/automations/:id/runs clears this automation's run history (the automation stays).
  if (request.method === 'DELETE' && action === 'runs') {
    const removed = Array.isArray(a.runs) ? a.runs.length : 0;
    a.runs = [];
    await save(env, owner, tag(list));
    return out({ ok: true, removed });
  }
  if (request.method === 'DELETE') {
    await save(env, owner, tag(list.filter((x) => x.id !== id)));
    return out({ ok: true });
  }
  if (request.method === 'POST' && action === 'run') {
    // The cooldown counts from when a run started, recorded before the model call, so parallel
    // "Run now" requests can't all slip through while the first one is still working. The check and
    // the mark run on a fresh read, under the owner's lock.
    const claim = await withOwnerLock(owner, async () => {
      const fresh = await load(env, owner);
      const cur = fresh.find((x) => x?.id === id);
      if (!cur) return { status: 404 };
      if (runningNow(cur, Date.now())) return { status: 429, error: 'This automation is already running.' };
      const started = Math.max(cur.lastRun || 0, cur.running || 0);
      const wait = started + RUN_NOW_COOLDOWN - Date.now();
      if (wait > 0) return { status: 429, error: `This automation just ran. Try again in ${Math.ceil(wait / 1000)} s.`, wait };
      cur.running = Date.now();
      await save(env, owner, tag(fresh));
      return { cur };
    });
    if (claim.status === 404) return out({ error: 'Automation not found' }, 404);
    if (claim.status === 429) return claim.wait > 0 ? json({ error: claim.error }, 429, { ...setCookie, 'retry-after': String(Math.ceil(claim.wait / 1000)) }) : out({ error: claim.error }, 429);
    const a = claim.cur;
    await execute(env, owner, a);
    const stored = await storeResult(env, owner, a);
    if (!stored) return out({ error: 'Automation not found' }, 404);
    return out({ automation: stored });
  }
  // POST /api/automations/:id/duplicate -> a copy of this automation's task, agent, mode and cadence.
  // The copy starts switched off, so it is reviewed before it spends model calls. Its run history,
  // failure streak and run mark are not copied, and a copy is never tied to an Agent Studio agent.
  if (request.method === 'POST' && action === 'duplicate') {
    if (list.length >= MAX_PER_OWNER) return out({ error: `You can keep up to ${MAX_PER_OWNER} automations.` }, 400);
    const { id: _id, runs: _r, lastRun: _l, failStreak: _s, pausedReason: _p, pausedAll: _pa, running: _g, next: _n, enabled: _e, createdAt: _c, agentId: _a, cid: _k, ...rest } = a;
    const copy = { id: randomId(9), ...rest, name: `${String(a.name || 'Automation').slice(0, 70)} (copy)`, enabled: false, createdAt: Date.now(), runs: [], next: nextRun(rest) };
    list.unshift(copy);
    await save(env, owner, tag(list));
    return out({ automation: copy }, 201);
  }
  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    if (EDITABLE.some((k) => body[k] !== undefined)) {
      // A scheduled Agent Studio agent keeps the cadence and task Studio gave it.
      if (a.agentId) return out({ error: 'Edit this schedule in Agent Studio.' }, 400);
      const edit = editFields(a, body);
      if (edit.error) return out({ error: edit.error }, 400);
      const cadenceChanged = (edit.fields.every && edit.fields.every !== a.every) || (edit.fields.hour !== undefined && edit.fields.hour !== a.hour);
      Object.assign(a, edit.fields);
      if (a.enabled && cadenceChanged) a.next = nextRun(a);
    }
    if (typeof body.enabled === 'boolean') {
      a.enabled = body.enabled;
      delete a.pausedAll; // a switch made here is the person's own choice, so resume-all leaves it alone
      if (a.enabled) { a.next = nextRun(a); a.failStreak = 0; delete a.pausedReason; }
      if (a.enabled && cid) delete a.fromBrowser; // switched on by the signed-in person: theirs now
    }
    await save(env, owner, tag(list));
    return out({ automation: a });
  }
  return out({ error: 'Method Not Allowed' }, 405);
}
