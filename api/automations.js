// Automations (Grok "Tasks"): agent tasks saved on the server that run on a
// schedule, whether or not the page is open. A Cloudflare cron (wrangler.jsonc
// triggers.crons, every 15 min) calls runDue(); each due automation runs through
// /api/run's own handler (all modes: think, deepsearch, browse) and keeps its
// last 10 results.
//
//   GET    /api/automations              -> { automations }
//   POST   /api/automations              { name, task, agent, mode, every, hour? } -> { automation }
//   POST   /api/automations/:id          { enabled } -> { automation }
//   POST   /api/automations/:id/run      -> { automation }   (runs now)
//   DELETE /api/automations/:id          -> { ok }
//   POST   /api/automations/agent/:agentId { schedule, agent, hour? } -> { automation }  (Studio schedule; 'none' removes)
//
// Owner: with a Cumulus ID access token (Authorization: Bearer), the person's cid, so their
// automations follow them to every device; the first signed-in request moves this browser's
// cookie-owned automations over. Without one, the browser's HttpOnly session cookie.

import { kv, randomId, readSession, seal, open, sessionCookie, sha256 } from './_vault.js';
import * as run from './run.js';
import { actFor } from './_internal.js';
import { skillById } from '../src/skills.js';
import { createCidVerifier } from './scalvs-agent.js';
import { asText } from './_text.js';

const EVERY = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3 };
// Agent Studio schedules -> automation cadence, and the standing task a scheduled agent runs.
const AGENT_EVERY = { hourly: 'hour', daily: 'day', weekly: 'week' };
export const AGENT_TASK = 'Scheduled run. Carry out your standing instructions and report what is new or changed since your last run, briefly.';
const MAX_PER_OWNER = 20;
const INDEX = 'auto:index';
const CURSOR = 'auto:cursor';
// One key per owner, next to the shared INDEX list: two people adding their first automation at the
// same moment both rewrite INDEX (read-modify-write, last write wins), so one of them could drop
// out of it for good. Their own marker key can't be lost that way; runDue reads both.
const OWNER_MARK = 'autoidx:';
// "Run now" waits this long after the automation's last run, so a page can't loop paid model calls.
export const RUN_NOW_COOLDOWN = 60e3;
const RUNNING_STALE = 10 * 60e3;
// Due automations started per cron tick, across all owners (bounds cost per tick).
export const PER_TICK = 10;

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
// Automation lists hold task text an owner typed: they are sealed at rest like everything else.
// With INF512_MASTER_KEY set they store as inf512-v1 envelopes; plaintext lists written before
// this (and lists when no master is configured, which stay plain JSON) both read back fine.
// The index and cursor stay plain: owner ids are already hashed and they name no content.
// Only object entries count: a stored list that isn't an array, or a null entry in it (a bad
// write, a hand-edited record), would otherwise stop every request and the cron at x.id.
const onlyObjects = (list) => (Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
// A sealed list that won't open (wrong or missing master key, damaged value) is not an empty one:
// treating it as empty would let the next save replace the person's automations for good.
class Unreadable extends Error {}
const load = async (env, owner) => {
  const raw = await getJson(env, `auto:${owner}`);
  if (!raw) return [];
  if (Array.isArray(raw)) return onlyObjects(raw); // pre-inf512 plaintext list
  if (typeof raw.sealed === 'string') {
    try { return onlyObjects(await open(env, raw.sealed, { purpose: 'automations', owner })); }
    catch (e) { throw new Unreadable(e?.message || 'sealed list failed to open'); }
  }
  return [];
};
const save = async (env, owner, list) => {
  if (!(await sealedOk(env))) { await kv(env).put(`auto:${owner}`, JSON.stringify(list)); return; }
  await kv(env).put(`auto:${owner}`, JSON.stringify({ sealed: await seal(env, list, { purpose: 'automations', owner }) }));
};
// One probe per process: does this environment have a master key? (seal() falls back to the
// legacy envelope without one, which would wrap automation lists needlessly).
let sealMode;
async function sealedOk(env) {
  sealMode ??= Boolean(await import('./_vault.js').then((m) => m.masterKey(env)));
  return sealMode;
}
async function addToIndex(env, owner) {
  const store = kv(env);
  if (typeof store.list === 'function' && !(await store.get(OWNER_MARK + owner))) await store.put(OWNER_MARK + owner, '1');
  const idx = (await getJson(env, INDEX)) || [];
  if (!idx.includes(owner)) { idx.push(owner); await store.put(INDEX, JSON.stringify(idx)); }
}

// Every owner with automations: the INDEX list (older records) plus the per-owner marker keys.
// In INDEX order first, then the rest sorted, so the round-robin cursor stays meaningful.
async function owners(env) {
  const idx = (await getJson(env, INDEX)) || [];
  const all = Array.isArray(idx) ? idx.filter((o) => typeof o === 'string') : [];
  const store = kv(env);
  if (typeof store.list !== 'function') return all;
  const seen = new Set(all);
  let cursor;
  for (let page = 0; page < 50; page++) {
    const res = await store.list({ prefix: OWNER_MARK, ...(cursor ? { cursor } : {}) });
    for (const { name } of res?.keys || []) {
      const owner = name.slice(OWNER_MARK.length);
      if (owner && !seen.has(owner)) { seen.add(owner); all.push(owner); }
    }
    if (res?.list_complete !== false || !res.cursor) break;
    cursor = res.cursor;
  }
  return all;
}

// Owners stay in the index after deleting everything (runDue skips empty lists): removing them
// is a read-modify-write on a KV key whose reads can be stale for a minute, which could leave a
// new automation out of the index for good.

// Write a run's result into the owner's current list, re-read just now, so a delete or a pause
// made while the model was working is kept (and a deleted automation does not come back). A new
// cadence or hour picked during the run keeps the run time it set.
async function storeResult(env, owner, a) {
  const list = await load(env, owner);
  const cur = list.find((x) => x.id === a.id);
  if (!cur) return null;
  const rescheduled = cur.every !== a.every || cur.hour !== a.hour;
  Object.assign(cur, { runs: a.runs, lastRun: a.lastRun, next: cur.enabled && !rescheduled ? a.next : cur.next });
  delete cur.running;
  await save(env, owner, list);
  return cur;
}

// An hourly run keeps its slot when the cron picked it up on time. Counting from the end of the
// run would put the next one just after the tick an hour later: every 75 minutes, not 60.
const SLOT_GRACE = 20 * 60e3; // one cron tick, plus runs started earlier in the same tick
function followingRun(a, slot, started) {
  if (a.every !== 'hour') return nextRun(a);
  const onTime = slot <= started && started - slot < SLOT_GRACE;
  return nextRun(a, onTime ? slot : started); // overdue or "Run now": a full hour from this start
}

async function execute(env, a) {
  const slot = a.next;
  const started = Date.now();
  // An account's automation runs with that account's connected apps (and their permissions).
  const req = actFor(new Request('https://scalvs.internal/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: a.agent, task: a.task, mode: a.mode, personality: a.personality, ...(a.skill ? { skill: a.skill } : {}), stream: false }),
  }), typeof a.cid === 'string' && a.cid ? `cid:${a.cid}` : null);
  let result;
  try {
    const res = await run.POST(req, env);
    const data = (await res.json().catch(() => null)) || {}; // a non-JSON or null reply is a failed run, not a TypeError message
    result = res.ok && data.output ? { at: Date.now(), ok: true, output: String(data.output).slice(0, 20000), shots: (data.shots || []).slice(-2) }
      : { at: Date.now(), ok: false, error: data.error || `Failed (${res.status})` };
  } catch (e) {
    result = { at: Date.now(), ok: false, error: String(e?.message || e).slice(0, 300) };
  }
  a.runs = [result, ...(a.runs || []).map(({ shots, ...r }) => r)].slice(0, 10); // screenshots only on the latest run
  a.lastRun = result.at;
  a.next = followingRun(a, slot, started);
  return a;
}

// Cron entry: runs due automations, at most PER_TICK per tick to bound cost. Owners are visited
// round-robin from a saved cursor, so when more are due than fit in one tick the ones left over
// go first next tick instead of the same owners always winning. One owner's broken record never
// stops the others. Returns how many automations ran.
export async function runDue(env, { now = Date.now } = {}) {
  // "Run now" and an earlier tick mark a run in progress before calling the model; don't start it a
  // second time. A marker older than RUNNING_STALE is from a run that died, so it no longer blocks.
  const isDue = (a) => Boolean(a?.enabled) && !(a.next > now()) && !(a.running && now() - a.running < RUNNING_STALE);
  const idx = await owners(env);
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
      for (const queued of list) {
        if (!isDue(queued)) continue;
        if (budget <= 0) { resumeAt = owner; break; }
        // Read again: earlier runs in this tick took a while, and this one may have been paused,
        // deleted or started elsewhere since.
        const current = await load(env, owner);
        const a = current.find((x) => x.id === queued.id);
        if (!isDue(a)) continue;
        budget--;
        a.running = now();
        await save(env, owner, current);
        await execute(env, a);
        await storeResult(env, owner, a);
      }
    } catch (e) {
      console.error('automations: owner skipped', e?.message || e);
    }
  }
  await kv(env).put(CURSOR, String(resumeAt));
  return PER_TICK - budget;
}

function clean(body) {
  const every = typeof body?.every === 'string' && Object.hasOwn(EVERY, body.every) ? body.every : 'day';
  const hour = Number.isInteger(body?.hour) && body.hour >= 0 && body.hour < 24 ? body.hour : 9;
  const agent = body?.agent || {};
  return {
    name: (asText(body?.name) || asText(body?.task) || 'Automation').trim().slice(0, 80),
    task: asText(body?.task).trim().slice(0, 6000),
    mode: ['think', 'deepsearch', 'browse', 'auto'].includes(body?.mode) ? body.mode : 'auto',
    personality: typeof body?.personality === 'string' ? body.personality.slice(0, 20) : '',
    // A /skill from the run it was made from; only known skill ids are kept.
    ...(skillById(body?.skill) ? { skill: skillById(body.skill).id } : {}),
    agent: { name: (asText(agent.name) || 'Agent').slice(0, 80), role: asText(agent.role).slice(0, 200), instructions: asText(agent.instructions).slice(0, 2000), tools: Array.isArray(agent.tools) && agent.tools.includes('Web search') ? ['Web search'] : [] },
    every, hour,
  };
}

let verifier = null;
/** Tests swap the Cumulus ID check; production verifies against the issuer (CID_ISSUER). */
export function useCidVerifier(fn) { verifier = fn; }
const cidVerifier = (env) => (verifier ??= createCidVerifier({ issuer: env?.CID_ISSUER || (typeof process !== 'undefined' ? process.env?.CID_ISSUER : undefined) || undefined }));

// The signed-in person's list, with this browser's cookie-owned automations moved in once.
async function cidOwner(env, cid, cookieOwner) {
  const owner = await sha256(`auto:cid:${cid}`);
  const list = await load(env, owner);
  // An unreadable browser list stays where it is; it must not lock the account out.
  const legacy = await load(env, cookieOwner).catch((e) => { if (e instanceof Unreadable) return []; throw e; });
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
  try { return await route(request, env); } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
    console.error('automations: saved list unreadable', e.message);
    return json({ error: 'Your saved automations could not be read, so nothing was changed. Try again later.' }, 503);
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
  const [, , , id, action] = url.pathname.split('/'); // /api/automations/:id/:action
  // Server-side bookkeeping (who a run acts for, where it came from) isn't sent to the browser.
  const view = (a) => { if (!a || typeof a !== 'object') return a; const { cid: _c, fromBrowser: _f, ...rest } = a; return rest; };
  const out = (body, status = 200) => json({
    ...body,
    ...(Array.isArray(body.automations) ? { automations: body.automations.map(view) } : {}),
    ...(body.automation ? { automation: view(body.automation) } : {}),
  }, status, setCookie);

  if (request.method === 'GET') return out({ automations: list });

  // An Agent Studio agent set to run hourly, daily or weekly: one automation per agent, kept in step
  // with the agent (schedule 'none' removes it).
  if (id === 'agent' && action) {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(action)) return out({ error: 'Unknown agent' }, 400);
    const body = (await request.json().catch(() => null)) || {};
    const every = typeof body.schedule === 'string' && Object.hasOwn(AGENT_EVERY, body.schedule) ? AGENT_EVERY[body.schedule] : null;
    const at = list.findIndex((x) => x.agentId === action);
    // Any older duplicates for this agent go; the first one is kept and updated.
    const dupes = list.filter((x, i) => x.agentId === action && i !== at);
    if (dupes.length) for (const d of dupes) list.splice(list.indexOf(d), 1);
    if (!every) {
      if (at >= 0) { list.splice(list.findIndex((x) => x.agentId === action), 1); }
      if (at >= 0 || dupes.length) await save(env, owner, tag(list));
      return out({ ok: true, automation: null });
    }
    const a = clean({ ...body, every, task: AGENT_TASK, name: `${(asText(body.agent?.name) || 'Agent').slice(0, 60)} (scheduled)` });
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

  if (request.method === 'DELETE') {
    await save(env, owner, tag(list.filter((x) => x.id !== id)));
    return out({ ok: true });
  }
  if (request.method === 'POST' && action === 'run') {
    // The cooldown counts from when a run started, recorded before the model call, so parallel
    // "Run now" requests can't all slip through while the first one is still working.
    const started = Math.max(a.lastRun || 0, a.running || 0);
    const wait = started + RUN_NOW_COOLDOWN - Date.now();
    if (wait > 0) return json({ error: `This automation just ran. Try again in ${Math.ceil(wait / 1000)} s.` }, 429, { ...setCookie, 'retry-after': String(Math.ceil(wait / 1000)) });
    a.running = Date.now();
    await save(env, owner, tag(list));
    await execute(env, a);
    const stored = await storeResult(env, owner, a);
    if (!stored) return out({ error: 'Automation not found' }, 404);
    return out({ automation: stored });
  }
  if (request.method === 'POST' && !action) {
    const body = (await request.json().catch(() => null)) || {};
    if (typeof body.enabled === 'boolean') {
      a.enabled = body.enabled;
      if (a.enabled) a.next = nextRun(a);
      if (a.enabled && cid) delete a.fromBrowser; // switched on by the signed-in person: theirs now
    }
    await save(env, owner, tag(list));
    return out({ automation: a });
  }
  return out({ error: 'Method Not Allowed' }, 405);
}
