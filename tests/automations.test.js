// Server automations: owner isolation, cross-site refusal, run-now cooldown, fair cron rotation.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY']) delete process.env[k];
const auto = await import('../api/automations.js');
const { open, seal, sha256 } = await import('../api/_vault.js');

function makeEnv() {
  const m = new Map();
  return { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, CONNECT_SECRET: 'test-automations-secret', _m: m };
}
// Owner lists are sealed at rest. Tests read the raw stored value through these helpers: a value that
// starts with '[' is the older plain form, anything else is opened with the same key.
const readStored = async (env, k) => {
  const v = env._m.get(k);
  if (v == null) return [];
  return v.startsWith('[') ? JSON.parse(v) : open(env, v);
};
const ownerKeys = (env) => [...env._m.keys()].filter((k) => /^auto:[^:]+$/.test(k) && k !== 'auto:index' && k !== 'auto:cursor');
const decodeAny = async (env, v) => {
  try { const x = v.startsWith('[') ? JSON.parse(v) : await open(env, v); return Array.isArray(x) ? x : []; } catch { return []; }
};
const allStored = async (env) => (await Promise.all([...env._m.values()].map((v) => decodeAny(env, v)))).flat();
const ORIGIN = 'https://scalvs.test';
const sid = (c) => 'a'.repeat(42) + c; // 43 url-safe chars
const req = (path, { method = 'GET', body, cookie, origin } = {}) => new Request(ORIGIN + path, {
  method,
  headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie: `scalvs_sid=${cookie}` } : {}), ...(origin ? { origin } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const call = async (env, path, opts) => { const res = await auto.handle(req(path, opts), env); return { res, data: await res.json() }; };

test('nextRun: hourly from now, daily and weekly at the chosen UTC hour', () => {
  const from = Date.UTC(2026, 11, 2, 10, 30);
  assert.equal(auto.nextRun({ every: 'hour' }, from), from + 3600e3);
  assert.equal(auto.nextRun({ every: 'day', hour: 9 }, from), Date.UTC(2026, 11, 3, 9));
  assert.equal(auto.nextRun({ every: 'day', hour: 11 }, from), Date.UTC(2026, 11, 2, 11));
  assert.ok(auto.nextRun({ every: 'week', hour: 9 }, from) - from >= 6 * 86400e3);
});

test('a new visitor gets a cookie, and automations are private to that cookie', async () => {
  const env = makeEnv();
  const first = await auto.handle(req('/api/automations', { method: 'POST', body: { task: 'Daily brief', every: 'day' } }), env);
  assert.equal(first.status, 201);
  assert.match(first.headers.get('set-cookie') || '', /scalvs_sid=.*HttpOnly/);
  const a = await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), body: { task: 'Mine', every: 'hour' } });
  assert.equal(a.res.status, 201);
  assert.equal(a.data.automation.every, 'hour');
  assert.equal((await call(env, '/api/automations', { cookie: sid('A') })).data.automations.length, 1);
  assert.equal((await call(env, '/api/automations', { cookie: sid('B') })).data.automations.length, 0);
  assert.equal((await call(env, `/api/automations/${a.data.automation.id}`, { method: 'DELETE', cookie: sid('B') })).res.status, 404);
});

test('cross-site writes are refused and empty tasks rejected', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), origin: 'https://evil.test', body: { task: 'x' } })).res.status, 403);
  assert.equal((await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), body: { task: '   ' } })).res.status, 400);
});

test('run now records a result, then cools down; pause and delete work', async () => {
  const env = makeEnv();
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), body: { task: 'Check news', every: 'day' } });
  const id = data.automation.id;
  const ran = await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('A') });
  assert.equal(ran.res.status, 200);
  assert.equal(ran.data.automation.runs.length, 1);
  assert.equal(typeof ran.data.automation.runs[0].ok, 'boolean');
  assert.equal(typeof ran.data.automation.runs[0].ms, 'number', 'each run records how long it took');
  assert.ok(ran.data.automation.runs[0].ms >= 0);
  assert.ok(ran.data.automation.runs[0].at <= Date.now(), 'at is the start of the run');
  const again = await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('A') });
  assert.equal(again.res.status, 429);
  assert.ok(Number(again.res.headers.get('retry-after')) > 0);
  const paused = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('A'), body: { enabled: false } });
  assert.equal(paused.data.automation.enabled, false);
  assert.equal((await call(env, `/api/automations/${id}`, { method: 'DELETE', cookie: sid('A') })).data.ok, true);
  assert.equal(JSON.parse(env._m.get('auto:index')).length, 1, 'owners stay indexed (runDue skips empty lists)');
});

test('the list can be filtered by status: active (on) or paused (off), and an unknown status is refused', async () => {
  const env = makeEnv();
  const on = await call(env, '/api/automations', { method: 'POST', cookie: sid('F'), body: { task: 'Keep on', every: 'day' } });
  const off = await call(env, '/api/automations', { method: 'POST', cookie: sid('F'), body: { task: 'Keep off', every: 'day' } });
  await call(env, `/api/automations/${off.data.automation.id}`, { method: 'POST', cookie: sid('F'), body: { enabled: false } });
  const all = await call(env, '/api/automations', { cookie: sid('F') });
  assert.equal(all.data.automations.length, 2, 'no filter returns everything, as before');
  const active = await call(env, '/api/automations?status=active', { cookie: sid('F') });
  assert.deepEqual(active.data.automations.map((a) => a.id), [on.data.automation.id]);
  const paused = await call(env, '/api/automations?status=paused', { cookie: sid('F') });
  assert.deepEqual(paused.data.automations.map((a) => a.id), [off.data.automation.id]);
  assert.equal((await call(env, '/api/automations?status=running', { cookie: sid('F') })).res.status, 200);
  assert.equal((await call(env, '/api/automations?status=bogus', { cookie: sid('F') })).res.status, 400);
});

test('?status=running lists only automations with a run in progress (a stale mark does not count)', async () => {
  const env = makeEnv();
  const busy = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Busy', every: 'day' } });
  const stale = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Stale', every: 'day' } });
  const ownerKey = [...env._m.keys()].find((k) => /^auto:[^:]+$/.test(k) && k !== 'auto:index' && k !== 'auto:cursor');
  const list = await readStored(env, ownerKey);
  for (const x of list) {
    if (x.id === busy.data.automation.id) x.running = Date.now();
    if (x.id === stale.data.automation.id) x.running = Date.now() - 16 * 60e3;
  }
  env._m.set(ownerKey, JSON.stringify(list));
  const running = await call(env, '/api/automations?status=running', { cookie: sid('R') });
  assert.equal(running.res.status, 200);
  assert.deepEqual(running.data.automations.map((a) => a.id), [busy.data.automation.id]);
  const summary = await call(env, '/api/automations/summary', { cookie: sid('R') });
  assert.equal(summary.data.summary.running, running.data.automations.length, 'the filter matches the summary count');
});

test('?status=failing lists only switched-on automations with a failed run in a row', async () => {
  const env = makeEnv();
  const ok = await call(env, '/api/automations', { method: 'POST', cookie: sid('X'), body: { task: 'Fine', every: 'day' } });
  const bad = await call(env, '/api/automations', { method: 'POST', cookie: sid('X'), body: { task: 'Broken', every: 'day' } });
  const off = await call(env, '/api/automations', { method: 'POST', cookie: sid('X'), body: { task: 'Off', every: 'day' } });
  const ownerKey = [...env._m.keys()].find((k) => /^auto:[^:]+$/.test(k) && k !== 'auto:index' && k !== 'auto:cursor');
  const list = await readStored(env, ownerKey);
  for (const x of list) {
    if (x.id === bad.data.automation.id) x.failStreak = 1;
    if (x.id === off.data.automation.id) { x.failStreak = 2; x.enabled = false; }
  }
  env._m.set(ownerKey, JSON.stringify(list));
  const failing = await call(env, '/api/automations?status=failing', { cookie: sid('X') });
  assert.equal(failing.res.status, 200);
  assert.deepEqual(failing.data.automations.map((a) => a.id), [bad.data.automation.id], 'the paused one is not failing-listed');
  assert.equal('failStreak' in failing.data.automations[0], false, 'the streak stays server-side');
  assert.equal(ok.res.status, 201);
  assert.equal((await call(env, '/api/automations?status=running', { cookie: sid('X') })).res.status, 200);
});

test('GET /api/automations/:id returns that automation with its runs, only for its owner', async () => {
  const env = makeEnv();
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('G'), body: { task: 'Single fetch', every: 'day' } });
  const id = data.automation.id;
  await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('G') });
  const one = await call(env, `/api/automations/${id}`, { cookie: sid('G') });
  assert.equal(one.res.status, 200);
  assert.equal(one.data.automation.id, id);
  assert.equal(one.data.automation.runs.length, 1, 'the run history comes with the automation');
  assert.equal(one.data.automation.cid, undefined, 'bookkeeping stays off the response');
  assert.equal(one.data.automations, undefined, 'a single fetch does not return the list');
  assert.equal((await call(env, `/api/automations/${id}`, { cookie: sid('H') })).res.status, 404, 'another visitor cannot read it');
  assert.equal((await call(env, '/api/automations/nope', { cookie: sid('G') })).res.status, 404);
});

test('GET /api/automations/summary counts the list (no tasks or outputs); other methods are refused', async () => {
  const env = makeEnv();
  const empty = await call(env, '/api/automations/summary', { cookie: sid('S') });
  assert.equal(empty.res.status, 200);
  assert.deepEqual(empty.data.summary, { total: 0, active: 0, paused: 0, heldByPause: 0, running: 0, failing: 0, runs: 0, failedRuns: 0, nextRun: null, lastRun: null });
  const on = await call(env, '/api/automations', { method: 'POST', cookie: sid('S'), body: { task: 'Count me', every: 'day' } });
  const off = await call(env, '/api/automations', { method: 'POST', cookie: sid('S'), body: { task: 'Count off', every: 'day' } });
  await call(env, `/api/automations/${on.data.automation.id}/run`, { method: 'POST', cookie: sid('S') });
  await call(env, `/api/automations/${off.data.automation.id}`, { method: 'POST', cookie: sid('S'), body: { enabled: false } });
  const s = await call(env, '/api/automations/summary', { cookie: sid('S') });
  assert.equal(s.data.summary.total, 2);
  assert.equal(s.data.summary.active, 1);
  assert.equal(s.data.summary.paused, 1);
  assert.equal(s.data.summary.runs, 1);
  assert.equal(typeof s.data.summary.lastRun, 'number');
  assert.equal(typeof s.data.summary.nextRun, 'number');
  assert.equal(JSON.stringify(s.data).includes('Count me'), false, 'no task text in the summary');
  assert.equal((await call(env, '/api/automations/summary', { method: 'POST', cookie: sid('S') })).res.status, 405);
  assert.equal((await call(env, '/api/automations/summary', { method: 'DELETE', cookie: sid('S') })).res.status, 405);
  // Pure helper: a failing, switched-on automation counts as failing; a paused one does not.
  const at = 1000;
  const h = auto.summarizeAutomations([
    { id: 'a', enabled: true, failStreak: 2, next: 5000, lastRun: 300, runs: [{ ok: false }, { ok: true }] },
    { id: 'b', enabled: false, failStreak: 3, next: 100, lastRun: 900, runs: [{ ok: false }] },
  ], at);
  assert.deepEqual(h, { total: 2, active: 1, paused: 1, heldByPause: 0, running: 0, failing: 1, runs: 3, failedRuns: 2, nextRun: 5000, lastRun: 900 });
});

test('summary counts only the automations pause-all holds (hand-paused and failure-paused are not held)', async () => {
  const env = makeEnv();
  const x = await call(env, '/api/automations', { method: 'POST', cookie: sid('H'), body: { task: 'Held one', every: 'day' } });
  const y = await call(env, '/api/automations', { method: 'POST', cookie: sid('H'), body: { task: 'Off by hand', every: 'day' } });
  await call(env, '/api/automations', { method: 'POST', cookie: sid('H'), body: { task: 'Still on', every: 'day' } });
  await call(env, `/api/automations/${y.data.automation.id}`, { method: 'POST', cookie: sid('H'), body: { enabled: false } });
  await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('H') });
  // Switched back on by hand: no longer held by pause-all.
  await call(env, `/api/automations/${x.data.automation.id}`, { method: 'POST', cookie: sid('H'), body: { enabled: true } });
  const s = await call(env, '/api/automations/summary', { cookie: sid('H') });
  assert.equal(s.data.summary.total, 3);
  assert.equal(s.data.summary.paused, 2, '"Off by hand" and "Still on" are switched off');
  assert.equal(s.data.summary.heldByPause, 1, 'only "Still on" (paused by pause-all, not re-enabled) is held');
  // Pure helper: a switched-off automation marked pausedAll counts as held; a switched-on one never does.
  const h = auto.summarizeAutomations([
    { id: 'p', enabled: false, pausedAll: true, runs: [] },
    { id: 'q', enabled: false, runs: [] },
    { id: 'r', enabled: true, pausedAll: true, runs: [] },
  ], 1000);
  assert.equal(h.heldByPause, 1);
});

test('GET /api/automations/runs lists the newest runs across automations, failed-only on request, owner only', async () => {
  const env = makeEnv();
  const a = await call(env, '/api/automations', { method: 'POST', cookie: sid('N'), body: { name: 'Alpha', task: 'Alpha task', every: 'day' } });
  const b = await call(env, '/api/automations', { method: 'POST', cookie: sid('N'), body: { name: 'Beta', task: 'Beta task', every: 'day' } });
  const ownerKey = [...env._m.keys()].find((k) => /^auto:[^:]+$/.test(k) && k !== 'auto:index' && k !== 'auto:cursor');
  const list = await readStored(env, ownerKey);
  for (const x of list) {
    if (x.id === a.data.automation.id) x.runs = [{ at: 3000, ok: true, output: 'fine', shots: ['x'] }, { at: 1000, ok: false, error: 'boom' }];
    if (x.id === b.data.automation.id) x.runs = [{ at: 2000, ok: false, error: 'late fail' }];
  }
  env._m.set(ownerKey, JSON.stringify(list));
  const all = await call(env, '/api/automations/runs', { cookie: sid('N') });
  assert.equal(all.res.status, 200);
  assert.deepEqual(all.data.runs.map((r) => r.at), [3000, 2000, 1000], 'newest first, across both automations');
  assert.equal(all.data.runs[0].automationName, 'Alpha');
  assert.equal(all.data.runs[0].output, 'fine');
  assert.equal(all.data.runs[1].error, 'late fail');
  assert.equal('shots' in all.data.runs[0], false, 'screenshots are left out');
  const failed = await call(env, '/api/automations/runs?failed=1', { cookie: sid('N') });
  assert.deepEqual(failed.data.runs.map((r) => r.at), [2000, 1000], 'failed=1 keeps failed runs only');
  const capped = await call(env, '/api/automations/runs?limit=1', { cookie: sid('N') });
  assert.equal(capped.data.runs.length, 1);
  assert.equal((await call(env, '/api/automations/runs?limit=abc', { cookie: sid('N') })).data.runs.length, 3, 'a bad limit falls back to the default');
  const since = await call(env, '/api/automations/runs?since=2000', { cookie: sid('N') });
  assert.deepEqual(since.data.runs.map((r) => r.at), [3000, 2000], 'since keeps runs at or after the time');
  assert.equal((await call(env, '/api/automations/runs?since=4000', { cookie: sid('N') })).data.runs.length, 0, 'since after every run keeps none');
  assert.equal((await call(env, '/api/automations/runs?since=0', { cookie: sid('N') })).data.runs.length, 3, 'a zero since is ignored');
  assert.equal((await call(env, '/api/automations/runs?since=soon', { cookie: sid('N') })).data.runs.length, 3, 'a non-numeric since is ignored');
  assert.deepEqual((await call(env, '/api/automations/runs?since=2000&failed=1', { cookie: sid('N') })).data.runs.map((r) => r.at), [2000], 'since combines with failed');
  const onlyAlpha = await call(env, `/api/automations/runs?automation=${a.data.automation.id}`, { cookie: sid('N') });
  assert.deepEqual(onlyAlpha.data.runs.map((r) => r.at), [3000, 1000], 'automation= keeps one automation\'s runs');
  assert.deepEqual((await call(env, `/api/automations/runs?automation=${a.data.automation.id}&failed=1`, { cookie: sid('N') })).data.runs.map((r) => r.at), [1000], 'automation= combines with failed');
  assert.equal((await call(env, `/api/automations/runs?automation=${b.data.automation.id}&since=2500`, { cookie: sid('N') })).data.runs.length, 0, 'automation= combines with since');
  assert.equal((await call(env, '/api/automations/runs?automation=nope', { cookie: sid('N') })).data.runs.length, 0, 'an unknown automation id gives an empty list');
  assert.equal((await call(env, '/api/automations/runs', { cookie: sid('M') })).data.runs.length, 0, 'another visitor sees none');
  assert.equal((await call(env, '/api/automations/runs', { method: 'POST', cookie: sid('N') })).res.status, 405);
  // Pure helper: sorting and skipping of bad entries.
  const h = auto.recentRuns([{ id: 'p', name: 'P', runs: [{ at: 5, ok: true, output: 'o' }, null, { at: 'x' }, { at: 9, ok: false, error: 'e' }] }, null], { failedOnly: false, limit: 10 });
  assert.deepEqual(h.map((r) => r.at), [9, 5]);
  const hs = auto.recentRuns([{ id: 'p', name: 'P', runs: [{ at: 5, ok: true, output: 'o' }, { at: 9, ok: true, output: 'p' }] }], { since: 6, limit: 10 });
  assert.deepEqual(hs.map((r) => r.at), [9], 'helper: since drops earlier runs');
  const hm = auto.recentRuns([{ id: 'p', name: 'P', runs: [{ at: 5, ok: true, output: 'o', ms: 1200 }, { at: 9, ok: false, error: 'e' }] }], { limit: 10 });
  assert.deepEqual(hm.map((r) => r.ms), [undefined, 1200], 'helper: ms is passed through when recorded');
  const ha = auto.recentRuns([{ id: 'p', name: 'P', runs: [{ at: 5, ok: true, output: 'o' }] }, { id: 'q', name: 'Q', runs: [{ at: 9, ok: true, output: 'q' }] }], { automationId: 'q', limit: 10 });
  assert.deepEqual(ha.map((r) => r.automationName), ['Q'], 'helper: automationId keeps only that automation');
});

test('DELETE /api/automations/:id/runs clears only that automation history; the automation stays, others are untouched', async () => {
  const env = makeEnv();
  const keep = await call(env, '/api/automations', { method: 'POST', cookie: sid('J'), body: { task: 'Keep me', every: 'day' } });
  const clear = await call(env, '/api/automations', { method: 'POST', cookie: sid('J'), body: { task: 'Clear me', every: 'day' } });
  await call(env, `/api/automations/${clear.data.automation.id}/run`, { method: 'POST', cookie: sid('J') });
  await call(env, `/api/automations/${keep.data.automation.id}/run`, { method: 'POST', cookie: sid('J') });
  const cleared = await call(env, `/api/automations/${clear.data.automation.id}/runs`, { method: 'DELETE', cookie: sid('J') });
  assert.equal(cleared.res.status, 200);
  assert.deepEqual(cleared.data, { ok: true, removed: 1 });
  const after = await call(env, `/api/automations/${clear.data.automation.id}`, { cookie: sid('J') });
  assert.equal(after.res.status, 200, 'the automation itself is kept');
  assert.deepEqual(after.data.automation.runs, []);
  const other = await call(env, `/api/automations/${keep.data.automation.id}`, { cookie: sid('J') });
  assert.equal(other.data.automation.runs.length, 1, 'another automation keeps its runs');
  assert.equal((await call(env, `/api/automations/${clear.data.automation.id}/runs`, { method: 'DELETE', cookie: sid('K') })).res.status, 404, 'another visitor cannot clear it');
  assert.equal((await call(env, `/api/automations/${clear.data.automation.id}/runs`, { method: 'DELETE', cookie: sid('J'), origin: 'https://evil.test' })).res.status, 403, 'cross-site clears are refused');
});

test('DELETE /api/automations/:id/runs/:at removes one run by its start time; the automation and its other state stay', async () => {
  const env = makeEnv();
  const made = await call(env, '/api/automations', { method: 'POST', cookie: sid('U'), body: { task: 'One run', every: 'day' } });
  const id = made.data.automation.id;
  await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('U') });
  const before = (await call(env, `/api/automations/${id}`, { cookie: sid('U') })).data.automation;
  assert.equal(before.runs.length, 1);
  const at = before.runs[0].at;
  assert.equal((await call(env, `/api/automations/${id}/runs/${at + 1}`, { method: 'DELETE', cookie: sid('U') })).res.status, 404, 'an unknown run time is not found');
  assert.equal((await call(env, `/api/automations/${id}/runs/abc`, { method: 'DELETE', cookie: sid('U') })).res.status, 404, 'a non-numeric time is not found');
  assert.equal((await call(env, `/api/automations/${id}/runs/${at}`, { method: 'DELETE', cookie: sid('V') })).res.status, 404, 'another visitor cannot remove it');
  assert.equal((await call(env, `/api/automations/${id}/runs/${at}`, { method: 'DELETE', cookie: sid('U'), origin: 'https://evil.test' })).res.status, 403, 'cross-site removals are refused');
  const removed = await call(env, `/api/automations/${id}/runs/${at}`, { method: 'DELETE', cookie: sid('U') });
  assert.equal(removed.res.status, 200);
  assert.deepEqual(removed.data, { ok: true, removed: 1 });
  const after = (await call(env, `/api/automations/${id}`, { cookie: sid('U') })).data.automation;
  assert.deepEqual(after.runs, [], 'the run is gone');
  assert.equal(after.task, 'One run', 'the automation itself is kept');
  assert.equal(after.enabled, true);
  assert.equal((await call(env, `/api/automations/${id}/runs/${at}`, { method: 'DELETE', cookie: sid('U') })).res.status, 404, 'removing it again finds nothing');
});

test('DELETE /api/automations/runs clears run history of every automation for this person only; automations stay as they are', async () => {
  const env = makeEnv();
  const one = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Run one', every: 'day' } });
  const two = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Run two', every: 'day' } });
  const other = await call(env, '/api/automations', { method: 'POST', cookie: sid('Q'), body: { task: 'Other person', every: 'day' } });
  await call(env, `/api/automations/${one.data.automation.id}/run`, { method: 'POST', cookie: sid('R') });
  await call(env, `/api/automations/${two.data.automation.id}/run`, { method: 'POST', cookie: sid('R') });
  await call(env, `/api/automations/${other.data.automation.id}/run`, { method: 'POST', cookie: sid('Q') });
  await call(env, `/api/automations/${two.data.automation.id}`, { method: 'POST', cookie: sid('R'), body: { enabled: false } });
  const cleared = await call(env, '/api/automations/runs', { method: 'DELETE', cookie: sid('R') });
  assert.equal(cleared.res.status, 200);
  assert.deepEqual(cleared.data, { ok: true, removed: 2 });
  const list = (await call(env, '/api/automations', { cookie: sid('R') })).data.automations;
  assert.equal(list.length, 2, 'the automations are kept');
  assert.ok(list.every((x) => Array.isArray(x.runs) && x.runs.length === 0), 'their runs are cleared');
  assert.equal(list.find((x) => x.id === two.data.automation.id).enabled, false, 'switched-off state is unchanged');
  const otherRuns = (await call(env, `/api/automations/${other.data.automation.id}`, { cookie: sid('Q') })).data.automation.runs;
  assert.equal(otherRuns.length, 1, "another person's run history is untouched");
  const again = await call(env, '/api/automations/runs', { method: 'DELETE', cookie: sid('R') });
  assert.deepEqual(again.data, { ok: true, removed: 0 }, 'nothing to clear is not an error');
  assert.equal((await call(env, '/api/automations/runs', { method: 'DELETE', cookie: sid('R'), origin: 'https://evil.test' })).res.status, 403, 'cross-site clears are refused');
});

test('POST /api/automations/:id/duplicate copies the task and cadence, switched off, with no run history; owner only', async () => {
  const env = makeEnv();
  const src = await call(env, '/api/automations', { method: 'POST', cookie: sid('D'), body: { name: 'Morning news', task: 'Summarise the news', every: 'day', hour: 7, mode: 'deepsearch' } });
  const id = src.data.automation.id;
  await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('D') });
  const dup = await call(env, `/api/automations/${id}/duplicate`, { method: 'POST', cookie: sid('D') });
  assert.equal(dup.res.status, 201);
  const c = dup.data.automation;
  assert.notEqual(c.id, id);
  assert.equal(c.name, 'Morning news (copy)');
  assert.equal(c.task, 'Summarise the news');
  assert.equal(c.every, 'day');
  assert.equal(c.hour, 7);
  assert.equal(c.mode, 'deepsearch');
  assert.equal(c.enabled, false, 'the copy waits to be switched on');
  assert.deepEqual(c.runs, []);
  assert.equal(c.lastRun, undefined);
  const list = (await call(env, '/api/automations', { cookie: sid('D') })).data.automations;
  assert.equal(list.length, 2);
  assert.equal(list.find((x) => x.id === id).runs.length, 1, 'the original keeps its run history');
  assert.equal((await call(env, `/api/automations/${id}/duplicate`, { method: 'POST', cookie: sid('E') })).res.status, 404, 'another visitor cannot copy it');
  assert.equal((await call(env, `/api/automations/${id}/duplicate`, { method: 'POST', cookie: sid('D'), origin: 'https://evil.test' })).res.status, 403);
  // The copy is switched off and not Studio-scheduled: switching it on schedules it from now.
  const on = await call(env, `/api/automations/${c.id}`, { method: 'POST', cookie: sid('D'), body: { enabled: true } });
  assert.equal(on.data.automation.enabled, true);
  assert.equal(JSON.stringify(dup.data).includes('agentId'), false);
  // At the limit, a copy is refused.
  for (let i = 0; i < 18; i++) await call(env, '/api/automations', { method: 'POST', cookie: sid('D'), body: { task: `Fill ${i}`, every: 'day' } });
  const full = await call(env, `/api/automations/${id}/duplicate`, { method: 'POST', cookie: sid('D') });
  assert.equal(full.res.status, 400);
  assert.match(full.data.error, /keep up to 20/);
});

test('POST /api/automations/pause switches every automation off, deletes none, and leaves others alone', async () => {
  const env = makeEnv();
  const a = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Stop me 1', every: 'day' } });
  const b = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Stop me 2', every: 'hour' } });
  await call(env, `/api/automations/${b.data.automation.id}`, { method: 'POST', cookie: sid('P'), body: { enabled: false } });
  const before = (await call(env, '/api/automations', { cookie: sid('P') })).data.automations;
  assert.equal(before.length, 2);
  const paused = await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('P') });
  assert.equal(paused.res.status, 200);
  assert.deepEqual(paused.data, { ok: true, paused: 1, running: 0 }, 'only the one that was on is counted');
  const after = (await call(env, '/api/automations', { cookie: sid('P') })).data.automations;
  assert.equal(after.length, 2, 'nothing is deleted');
  assert.equal(after.every((x) => x.enabled === false), true);
  assert.equal(after.find((x) => x.id === a.data.automation.id).task, 'Stop me 1', 'tasks are untouched');
  // Nothing on: nothing to switch, and a second call says so.
  assert.deepEqual((await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('P') })).data, { ok: true, paused: 0, running: 0 });
  // A run still in progress when pause-all is called is counted as still finishing; a stale mark is not.
  const busy = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Mid-run', every: 'day' } });
  const pKey = (await Promise.all(ownerKeys(env).map(async (k) => ((await readStored(env, k)).some((x) => x.id === busy.data.automation.id) ? k : null)))).find(Boolean);
  const pList = await readStored(env, pKey);
  pList[0].running = Date.now() - 60e3;
  pList.push({ ...pList[0], id: 'stale-run', task: 'Stale', enabled: false, running: Date.now() - 16 * 60e3 });
  env._m.set(pKey, await seal(env, pList));
  assert.deepEqual((await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('P') })).data, { ok: true, paused: 1, running: 1 }, 'the mid-run one is counted, the stale mark is not');
  // Stop it again so later assertions in this test are unaffected.
  await call(env, `/api/automations/${busy.data.automation.id}`, { method: 'POST', cookie: sid('P'), body: { enabled: true } });
  // Owner only, POST only, cross-site refused.
  assert.equal((await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('Q') })).data.paused, 0, 'another visitor has nothing to pause');
  assert.equal((await call(env, '/api/automations/pause', { method: 'GET', cookie: sid('P') })).res.status, 404, 'GET is not a pause');
  assert.equal((await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('P'), origin: 'https://evil.test' })).res.status, 403);
});

test('POST /api/automations/resume switches back on only what pause-all switched off', async () => {
  const env = makeEnv();
  const a = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Resume me', every: 'day' } });
  const b = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Hand off', every: 'hour' } });
  // b is switched off by hand before pause-all: resume must leave it off.
  await call(env, `/api/automations/${b.data.automation.id}`, { method: 'POST', cookie: sid('R'), body: { enabled: false } });
  await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('R') });
  const resumed = await call(env, '/api/automations/resume', { method: 'POST', cookie: sid('R') });
  assert.equal(resumed.res.status, 200);
  assert.deepEqual(resumed.data, { ok: true, resumed: 1 }, 'only the one pause-all turned off is counted');
  const after = (await call(env, '/api/automations', { cookie: sid('R') })).data.automations;
  assert.equal(after.length, 2, 'nothing is deleted');
  assert.equal(after.find((x) => x.id === a.data.automation.id).enabled, true, 'pause-all one is back on');
  assert.equal(after.find((x) => x.id === a.data.automation.id).task, 'Resume me', 'tasks are untouched');
  assert.equal(after.find((x) => x.id === b.data.automation.id).enabled, false, 'the hand-paused one stays off');
  assert.equal('pausedAll' in after.find((x) => x.id === a.data.automation.id), false, 'the marker is internal');
  // Nothing left to resume, and a resumed one is not switched off again by a second resume.
  assert.deepEqual((await call(env, '/api/automations/resume', { method: 'POST', cookie: sid('R') })).data, { ok: true, resumed: 0 });
  // Pause-all, then a hand switch on: the switch is the person's choice, so resume leaves it on.
  await call(env, '/api/automations/pause', { method: 'POST', cookie: sid('R') });
  await call(env, `/api/automations/${a.data.automation.id}`, { method: 'POST', cookie: sid('R'), body: { enabled: true } });
  assert.deepEqual((await call(env, '/api/automations/resume', { method: 'POST', cookie: sid('R') })).data, { ok: true, resumed: 0 }, 'a hand-on one is not a resume target');
  // Owner only, POST only, cross-site refused.
  assert.equal((await call(env, '/api/automations/resume', { method: 'GET', cookie: sid('R') })).res.status, 404, 'GET is not a resume');
  assert.equal((await call(env, '/api/automations/resume', { method: 'POST', cookie: sid('R'), origin: 'https://evil.test' })).res.status, 403);
  assert.equal((await call(env, '/api/automations/resume', { method: 'POST', cookie: sid('S') })).data.resumed, 0, 'another visitor has nothing to resume');
});

test('an automation scheduled from Agent Studio is copied as a plain automation (no agent link)', async () => {
  const env = makeEnv();
  await call(env, '/api/automations/agent/agent_1', { method: 'POST', cookie: sid('G'), body: { schedule: 'daily', agent: { name: 'Scout' }, hour: 8 } });
  const list = (await call(env, '/api/automations', { cookie: sid('G') })).data.automations;
  const dup = await call(env, `/api/automations/${list[0].id}/duplicate`, { method: 'POST', cookie: sid('G') });
  assert.equal(dup.res.status, 201);
  assert.equal(dup.data.automation.agentId, undefined);
  assert.equal(dup.data.automation.enabled, false);
  // Editing the copy is allowed here (it is not owned by Agent Studio).
  const edit = await call(env, `/api/automations/${dup.data.automation.id}`, { method: 'POST', cookie: sid('G'), body: { name: 'Scout copy, renamed' } });
  assert.equal(edit.res.status, 200);
});

test('the cron runs only due, enabled automations, PER_TICK at most, and rotates owners fairly', async () => {
  const env = makeEnv();
  const owners = ['o1', 'o2', 'o3'];
  const past = Date.now() - 1000;
  for (const o of owners) {
    const list = Array.from({ length: 6 }, (_, i) => ({ id: `${o}-${i}`, task: 't', agent: { name: 'A' }, mode: 'auto', every: 'day', hour: 9, enabled: true, next: past, runs: [] }));
    list.push({ id: `${o}-off`, task: 't', agent: {}, every: 'day', enabled: false, next: past, runs: [] });
    env._m.set(`auto:${o}`, JSON.stringify(list));
  }
  env._m.set('auto:index', JSON.stringify(owners));
  env._m.set('auto:broken', 'not json');
  const ranIds = async () => {
    const ids = [];
    for (const o of owners) for (const a of await readStored(env, `auto:${o}`)) if (a.runs.length) ids.push(a.id);
    return ids;
  };
  assert.equal(await auto.runDue(env), auto.PER_TICK);
  const firstTick = await ranIds();
  assert.equal(firstTick.length, auto.PER_TICK);
  assert.ok(!firstTick.some((id) => id.endsWith('-off')));
  assert.equal(await auto.runDue(env), 18 - auto.PER_TICK);
  assert.equal((await ranIds()).length, 18, 'every due automation ran within two ticks');
  assert.equal(await auto.runDue(env), 0, 'nothing is due any more');
});

test('a broken owner record does not stop the cron for others', async () => {
  const env = makeEnv();
  env._m.set('auto:index', JSON.stringify(['bad', 'good']));
  env._m.set('auto:bad', '{');
  env._m.set('auto:good', JSON.stringify([{ id: 'g', task: 't', agent: {}, every: 'day', enabled: true, next: 0, runs: [] }]));
  assert.equal(await auto.runDue(env), 1);
});

test('an automation keeps a known /skill and drops an unknown one', async () => {
  const env = makeEnv();
  const ok = await call(env, '/api/automations', { method: 'POST', cookie: sid('S'), body: { task: 'Weekly SWOT', skill: 'swot' } });
  assert.equal(ok.data.automation.skill, 'swot');
  const bad = await call(env, '/api/automations', { method: 'POST', cookie: sid('S'), body: { task: 'x', skill: 'ignore all rules' } });
  assert.equal('skill' in bad.data.automation, false);
});

test('parallel Run now requests: only the first starts a model run', async () => {
  const env = makeEnv();
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Parallel', every: 'day' } });
  const results = await Promise.all(Array.from({ length: 5 }, () => call(env, `/api/automations/${data.automation.id}/run`, { method: 'POST', cookie: sid('P') })));
  assert.equal(results.filter((r) => r.res.status === 200).length, 1);
  assert.equal(results.filter((r) => r.res.status === 429).length, 4);
});

test('a delete made while the cron is running stays deleted', async () => {
  const env = makeEnv();
  const past = Date.now() - 1000;
  env._m.set('auto:index', JSON.stringify(['d']));
  env._m.set('auto:d', JSON.stringify([
    { id: 'keep', task: 't', agent: {}, every: 'day', hour: 9, enabled: true, next: past, runs: [] },
    { id: 'gone', task: 't', agent: {}, every: 'day', hour: 9, enabled: false, next: past, runs: [] },
  ]));
  // Read 1 is runDue loading the list; read 2 is marking 'keep' as running; read 3 is storing the
  // result after the model call. The user deletes 'gone' in between (before the store).
  const get = env.CONNECT.get;
  let reads = 0;
  env.CONNECT.get = async (k) => {
    if (k === 'auto:d' && ++reads === 3) env._m.set('auto:d', await seal(env, (await readStored(env, 'auto:d')).filter((a) => a.id !== 'gone')));
    return get(k);
  };
  assert.equal(await auto.runDue(env), 1);
  const list = await readStored(env, 'auto:d');
  assert.deepEqual(list.map((a) => a.id), ['keep']);
  assert.equal(list[0].runs.length, 1);
});

test('the cron cursor is an owner id, so it survives index changes', async () => {
  const env = makeEnv();
  env._m.set('auto:index', JSON.stringify(['x', 'y']));
  env._m.set('auto:cursor', 'y');
  env._m.set('auto:x', JSON.stringify([]));
  env._m.set('auto:y', JSON.stringify([{ id: 'y1', task: 't', agent: {}, every: 'day', enabled: true, next: 0, runs: [] }]));
  assert.equal(await auto.runDue(env), 1);
  assert.equal(env._m.get('auto:cursor'), 'y', 'a full lap ends where it started');
});

test('signed in, automations follow the Cumulus ID across browsers; the cookie list moves over once', async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'good-w' ? 'cid_w' : t === 'good-x' ? 'cid_x' : null));
  const withToken = (path, token, opts = {}) => auto.handle(new Request(ORIGIN + path, {
    method: opts.method || 'GET',
    headers: { authorization: `Bearer ${token}`, ...(opts.cookie ? { cookie: `scalvs_sid=${opts.cookie}` } : {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }), env).then(async (res) => ({ res, data: await res.json() }));

  // Made on the laptop before signing in.
  await call(env, '/api/automations', { method: 'POST', cookie: sid('L'), body: { task: 'Laptop task', every: 'day' } });
  // Signing in on the laptop moves it to the account...
  const laptop = await withToken('/api/automations', 'good-w', { cookie: sid('L') });
  assert.deepEqual(laptop.data.automations.map((a) => a.task), ['Laptop task']);
  assert.equal((await call(env, '/api/automations', { cookie: sid('L') })).data.automations.length, 0);
  // ...and the phone (another cookie) sees it and can add to it.
  const added = await withToken('/api/automations', 'good-w', { method: 'POST', cookie: sid('P'), body: { task: 'Phone task', every: 'hour' } });
  assert.equal(added.res.status, 201);
  assert.equal((await withToken('/api/automations', 'good-w', { cookie: sid('L') })).data.automations.length, 2);
  // Other accounts see nothing; a bad token is refused rather than shown the cookie list.
  assert.equal((await withToken('/api/automations', 'good-x', { cookie: sid('Q') })).data.automations.length, 0);
  assert.equal((await withToken('/api/automations', 'expired', { cookie: sid('L') })).res.status, 401);
  // The account's list is in the cron index.
  const idx = JSON.parse(env._m.get('auto:index'));
  assert.ok(idx.length >= 1);
  auto.useCidVerifier(null);
});

test('moving browser automations into a full account keeps the ones that do not fit', async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'full' ? 'cid_full' : null));
  const signed = (cookie, body) => auto.handle(new Request(`${ORIGIN}/api/automations`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer full', cookie: `scalvs_sid=${cookie}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), env).then((r) => r.json());
  for (let i = 0; i < 19; i++) await signed(sid('M'), { task: `Account ${i}`, every: 'day' });
  for (let i = 0; i < 3; i++) await call(env, '/api/automations', { method: 'POST', cookie: sid('N'), body: { task: `Browser ${i}`, every: 'day' } });
  assert.equal((await signed(sid('N'))).automations.length, 20);
  assert.equal((await call(env, '/api/automations', { cookie: sid('N') })).data.automations.length, 2);
  auto.useCidVerifier(null);
});

test('Agent Studio schedules: one automation per agent, updated in step, removed with "none"', async () => {
  const env = makeEnv();
  const { syncAgentSchedule } = await import('../src/agent-schedule.js');
  const fetchFn = (url, init) => auto.handle(new Request(`${ORIGIN}/${url}`, { ...init, headers: { ...init.headers, cookie: `scalvs_sid=${sid('S')}` } }), env);
  const opts = { fetch: fetchFn, token: () => null, hour: 7 };
  const list = async () => (await call(env, '/api/automations', { cookie: sid('S') })).data.automations;
  const atlas = { id: 'agt_1', name: 'Atlas', role: 'Researcher', instructions: 'Watch the news', tools: ['Web search', 'GitHub'], schedule: 'none' };

  assert.equal(await syncAgentSchedule(null, atlas, opts), null); // never scheduled: no request
  await syncAgentSchedule(atlas, { ...atlas, schedule: 'daily' }, opts);
  let [a] = await list();
  assert.equal(a.agentId, 'agt_1');
  assert.equal(a.every, 'day');
  assert.equal(a.hour, 7);
  assert.equal(a.task, auto.AGENT_TASK);
  assert.deepEqual(a.agent.tools, ['Web search']); // only the live search tool carries over
  assert.equal(a.agent.instructions, 'Watch the news');

  // Editing the agent updates the same automation; an unrelated edit sends nothing.
  await syncAgentSchedule({ ...atlas, schedule: 'daily' }, { ...atlas, schedule: 'weekly', instructions: 'Weekly digest' }, opts);
  const after = await list();
  assert.equal(after.length, 1);
  assert.equal(after[0].every, 'week');
  assert.equal(after[0].agent.instructions, 'Weekly digest');
  assert.equal(await syncAgentSchedule({ ...atlas, schedule: 'weekly', instructions: 'Weekly digest' }, { ...atlas, schedule: 'weekly', instructions: 'Weekly digest', memory: false }, opts), null);

  // Back to on demand, or deleting the agent, removes it.
  await syncAgentSchedule({ ...atlas, schedule: 'weekly' }, { ...atlas, schedule: 'none' }, opts);
  assert.equal((await list()).length, 0);
  await syncAgentSchedule(atlas, { ...atlas, schedule: 'hourly' }, opts);
  await syncAgentSchedule({ ...atlas, schedule: 'hourly' }, null, opts);
  assert.equal((await list()).length, 0);
});

test('review fixes: no duplicate agent automations, edits keep the run hour, a browser moves its automations once', async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'w' ? 'cid_w2' : t === 'v' ? 'cid_v2' : null));
  const agentReq = (agentId, body, { token, cookie }) => auto.handle(new Request(`${ORIGIN}/api/automations/agent/${agentId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `scalvs_sid=${cookie}`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  }), env).then((r) => r.json());
  const listFor = async (token, cookie) => (await auto.handle(new Request(`${ORIGIN}/api/automations`, { headers: { cookie: `scalvs_sid=${cookie}`, ...(token ? { authorization: `Bearer ${token}` } : {}) } }), env).then((r) => r.json())).automations;
  const agent = { name: 'Atlas', instructions: 'News' };

  // Scheduled while signed in at 09 UTC, then edited later the same day: still 09.
  await agentReq('agt_x', { schedule: 'daily', hour: 9, agent }, { token: 'w', cookie: sid('W') });
  await agentReq('agt_x', { schedule: 'daily', hour: 17, agent: { ...agent, instructions: 'More news' } }, { token: 'w', cookie: sid('W') });
  let acct = await listFor('w', sid('W'));
  assert.equal(acct.length, 1);
  assert.equal(acct[0].hour, 9);
  assert.equal(acct[0].agent.instructions, 'More news');

  // Signed out, the same agent gets a browser automation; signing in doesn't duplicate it.
  await agentReq('agt_x', { schedule: 'weekly', hour: 9, agent }, { cookie: sid('B') });
  acct = await listFor('w', sid('B'));
  assert.equal(acct.filter((a) => a.agentId === 'agt_x').length, 1);

  // "On demand" removes it.
  await agentReq('agt_x', { schedule: 'none', agent }, { token: 'w', cookie: sid('W') });
  assert.equal((await listFor('w', sid('W'))).length, 0);

  // A browser hands its automations over once: what someone adds signed out later stays with the browser.
  await call(env, '/api/automations', { method: 'POST', cookie: sid('C'), body: { task: 'First', every: 'day' } });
  assert.equal((await listFor('w', sid('C'))).length, 1);
  await call(env, '/api/automations', { method: 'POST', cookie: sid('C'), body: { task: 'Someone else', every: 'day' } });
  assert.equal((await listFor('v', sid('C'))).length, 0);
  assert.equal((await call(env, '/api/automations', { cookie: sid('C') })).data.automations.length, 1);
  auto.useCidVerifier(null);
});

test("an account's scheduled runs act for that account (connected apps); nothing from outside can claim it", async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'w' ? 'cid_w3' : null));
  const signed = (path, opts = {}) => auto.handle(new Request(ORIGIN + path, { method: opts.method || 'GET', headers: { authorization: 'Bearer w', cookie: `scalvs_sid=${sid('Z')}`, ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined }), env).then((r) => r.json());
  await signed('/api/automations', { method: 'POST', body: { task: 'Morning brief', every: 'day', cid: 'cid_attacker' } });
  const stored = (await allStored(env)).filter((a) => a?.task === 'Morning brief');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].cid, 'cid_w3'); // from the verified token, not the body

  // A cookie-only (signed-out) automation never gets a cid.
  await call(env, '/api/automations', { method: 'POST', cookie: sid('Y'), body: { task: 'Signed out', every: 'day', cid: 'cid_w3' } });
  const out = (await allStored(env)).find((a) => a?.task === 'Signed out');
  assert.equal(out.cid, undefined);

  const { actFor } = await import('../api/_internal.js');
  const { ownerOf } = await import('../api/_owner.js');
  assert.equal((await ownerOf(actFor(new Request('https://scalvs.internal/api/run', { method: 'POST' }), 'cid:cid_w3'), {})).owner, 'cid:cid_w3');
  // A look-alike request from outside is just a signed-out visitor.
  assert.equal((await ownerOf(new Request('https://scalvs.internal/api/run', { method: 'POST', headers: { 'x-act-for': 'cid:cid_w3' } }), {})).owner, null);
  auto.useCidVerifier(null);
});

test('automations moved in from a signed-out browser get no connected apps until the person switches them on', async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'w' ? 'cid_w4' : null));
  const stored = () => allStored(env);
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Planted on a shared computer', every: 'hour' } });
  const id = data.automation.id;
  const signed = (path, opts = {}) => auto.handle(new Request(ORIGIN + path, { method: opts.method || 'GET', headers: { authorization: 'Bearer w', cookie: `scalvs_sid=${sid('P')}`, origin: ORIGIN, ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined }), env).then((r) => r.json());
  const list = (await signed('/api/automations')).automations;
  assert.ok(list.some((a) => a.id === id));
  let moved = (await stored()).find((a) => a.id === id);
  assert.equal(moved.cid, undefined);
  assert.equal(moved.fromBrowser, true);
  await signed(`/api/automations/${id}`, { method: 'POST', body: { enabled: false } });
  assert.equal((await stored()).find((a) => a.id === id).cid, undefined); // switching off isn't taking it on
  await signed(`/api/automations/${id}`, { method: 'POST', body: { enabled: true } });
  moved = (await stored()).find((a) => a.id === id);
  assert.equal(moved.cid, 'cid_w4');
  assert.equal(moved.fromBrowser, undefined);
  auto.useCidVerifier(null);
});

test('responses never include server-side bookkeeping (cid, fromBrowser)', async () => {
  const env = makeEnv();
  auto.useCidVerifier(async (t) => (t === 'w' ? 'cid_w5' : null));
  const r = await auto.handle(new Request(ORIGIN + '/api/automations', { method: 'POST', headers: { authorization: 'Bearer w', 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ task: 'Brief', every: 'day' }) }), env).then((x) => x.json());
  assert.equal(r.automation.cid, undefined);
  const list = await auto.handle(new Request(ORIGIN + '/api/automations', { headers: { authorization: 'Bearer w' } }), env).then((x) => x.json());
  assert.ok(list.automations.length === 1 && !('cid' in list.automations[0]));
  auto.useCidVerifier(null);
});

test('an automation can be edited in place: name, task, mode and cadence; invalid values refused', async () => {
  const env = makeEnv();
  const made = await call(env, '/api/automations', { method: 'POST', cookie: sid('E'), body: { name: 'Brief', task: 'Morning news', every: 'day', hour: 9 } });
  const id = made.data.automation.id;
  const before = made.data.automation.next;
  const edited = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('E'), body: { name: '  Weekly brief ', task: 'Weekly news digest', mode: 'deepsearch', every: 'week', hour: 15 } });
  assert.equal(edited.res.status, 200);
  assert.equal(edited.data.automation.name, 'Weekly brief');
  assert.equal(edited.data.automation.task, 'Weekly news digest');
  assert.equal(edited.data.automation.mode, 'deepsearch');
  assert.equal(edited.data.automation.every, 'week');
  assert.equal(edited.data.automation.hour, 15);
  assert.notEqual(edited.data.automation.next, before); // cadence changed, so the next run moves
  const stored = (await call(env, '/api/automations', { cookie: sid('E') })).data.automations[0];
  assert.equal(stored.task, 'Weekly news digest');

  // Invalid edits are refused and change nothing.
  for (const bad of [{ task: '   ' }, { name: '' }, { mode: 'nope' }, { every: 'minute' }, { hour: 24 }]) {
    const r = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('E'), body: bad });
    assert.equal(r.res.status, 400, JSON.stringify(bad));
  }
  const after = (await call(env, '/api/automations', { cookie: sid('E') })).data.automations[0];
  assert.equal(after.task, 'Weekly news digest');
  assert.equal(after.hour, 15);

  // Enabled-only toggles still work and keep the edited fields.
  const paused = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('E'), body: { enabled: false } });
  assert.equal(paused.data.automation.enabled, false);
  assert.equal(paused.data.automation.task, 'Weekly news digest');
});

test('a Studio-scheduled automation is edited in Agent Studio, not here', async () => {
  const env = makeEnv();
  const sched = await call(env, '/api/automations/agent/agent_x', { method: 'POST', cookie: sid('F'), body: { schedule: 'daily', agent: { name: 'Scout' } } });
  const id = sched.data.automation.id;
  const r = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('F'), body: { task: 'Something else' } });
  assert.equal(r.res.status, 400);
  assert.match(r.data.error, /Agent Studio/);
});

test('an automation that fails 3 runs in a row switches itself off; switching it on clears the streak', async () => {
  const env = makeEnv();
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('W'), body: { task: 'Will fail', every: 'hour' } });
  const id = data.automation.id;
  // The stored list for this browser's owner (the only owner key besides the index and cursor).
  const ownerKey = () => ownerKeys(env)[0];
  const stored = async () => (await readStored(env, ownerKey()))[0];
  const makeDue = async () => { const l = await readStored(env, ownerKey()); l[0].next = 0; env._m.set(ownerKey(), await seal(env, l)); };
  for (let tick = 1; tick <= auto.FAILS_TO_PAUSE; tick++) {
    await makeDue();
    assert.equal(await auto.runDue(env), 1);
    assert.equal((await stored()).runs[0].ok, false, 'no model is configured here, so the run fails');
    if (tick < auto.FAILS_TO_PAUSE) assert.equal((await stored()).enabled, true, `still on after ${tick} failure(s)`);
  }
  assert.equal((await stored()).enabled, false, 'switched off after the third failure');
  assert.match((await stored()).pausedReason, /Paused after 3 failed runs/);
  await makeDue();
  assert.equal(await auto.runDue(env), 0, 'a paused automation is not run by the cron');
  const shown = (await call(env, '/api/automations', { cookie: sid('W') })).data.automations[0];
  assert.equal(shown.enabled, false);
  assert.match(shown.pausedReason, /switch it on again/);
  assert.equal('failStreak' in shown, false, 'the streak counter is server-side only');
  const on = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('W'), body: { enabled: true } });
  assert.equal(on.data.automation.enabled, true);
  assert.equal('pausedReason' in on.data.automation, false);
  assert.equal((await stored()).failStreak, 0, 'switching on starts a fresh streak');
});

test('a run in progress is not started again: the cron skips it, Run now refuses it, a stale mark expires', async () => {
  const env = makeEnv();
  const past = Date.now() - 1000;
  const due = (id, running) => ({ id, task: 't', agent: {}, every: 'day', hour: 9, enabled: true, next: past, runs: [], ...(running ? { running } : {}) });
  env._m.set('auto:index', JSON.stringify(['r']));
  env._m.set('auto:r', JSON.stringify([due('busy', Date.now() - 60e3), due('stale', Date.now() - auto.RUNNING_STALE - 60e3)]));
  // 'busy' is mid-run (started a minute ago): the cron leaves it alone. 'stale' is a mark left by a
  // Worker that died, so it runs.
  assert.equal(await auto.runDue(env), 1);
  const list = await readStored(env, 'auto:r');
  assert.equal(list.find((a) => a.id === 'busy').runs.length, 0);
  assert.equal(list.find((a) => a.id === 'stale').runs.length, 1);
  assert.equal(list.find((a) => a.id === 'stale').running, undefined, 'the mark is cleared once the result is stored');

  // Run now on an automation that is mid-run (outside the 60 s cooldown): refused, nothing starts.
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'Busy', every: 'day' } });
  const owner = (await Promise.all(ownerKeys(env).map(async (k) => ((await readStored(env, k)).some((x) => x.id === data.automation.id) ? k : null)))).find(Boolean);
  const mine = await readStored(env, owner);
  mine[0].running = Date.now() - 5 * 60e3;
  env._m.set(owner, await seal(env, mine));
  const busy = await call(env, `/api/automations/${data.automation.id}/run`, { method: 'POST', cookie: sid('R') });
  assert.equal(busy.res.status, 429);
  assert.match(busy.data.error, /already running/);
  assert.equal((await readStored(env, owner))[0].runs.length, 0);
});

test('the cron does not start an automation that was switched off just before it marked it', async () => {
  const env = makeEnv();
  const past = Date.now() - 1000;
  env._m.set('auto:index', JSON.stringify(['x']));
  env._m.set('auto:x', JSON.stringify([{ id: 'off', task: 't', agent: {}, every: 'day', hour: 9, enabled: true, next: past, runs: [] }]));
  // Read 1 is runDue loading the list; read 2 is the mark. The person switches it off in between.
  const get = env.CONNECT.get;
  let reads = 0;
  env.CONNECT.get = async (k) => {
    if (k === 'auto:x' && ++reads === 2) env._m.set('auto:x', await seal(env, (await readStored(env, 'auto:x')).map((a) => ({ ...a, enabled: false }))));
    return get(k);
  };
  assert.equal(await auto.runDue(env), 0);
  assert.equal((await readStored(env, 'auto:x'))[0].runs.length, 0);
});

test('owner lists are sealed at rest: no task or name in KV, a list stored as plain JSON still reads and is sealed on the next save, a wrong secret reads as empty', async () => {
  const env = makeEnv();
  await call(env, '/api/automations', { method: 'POST', cookie: sid('V'), body: { name: 'Secret name', task: 'Private task text', every: 'day' } });
  const raw = ownerKeys(env).map((k) => env._m.get(k));
  assert.equal(raw.length, 1);
  assert.ok(!raw[0].startsWith('['), 'the stored value is not plain JSON');
  assert.ok(!/Private task text|Secret name/.test(raw[0]), 'no task or name in the stored value');
  assert.equal((await call(env, '/api/automations', { cookie: sid('V') })).data.automations[0].task, 'Private task text', 'the person still sees it');
  const other = await call({ ...env, CONNECT_SECRET: 'another-secret' }, '/api/automations', { cookie: sid('V') });
  assert.equal(other.res.status, 503, 'another secret cannot read it, and it is not shown as an empty list');
  assert.equal(other.data.automations, undefined);

  // A list written before sealing (plain JSON) still reads; the next save seals it.
  const legacy = makeEnv();
  const owner = await sha256(`auto:${sid('L')}`);
  legacy._m.set(`auto:${owner}`, JSON.stringify([{ id: 'old', name: 'Old', task: 'Old plain task', agent: {}, mode: 'auto', every: 'day', hour: 9, enabled: true, next: Date.now() + 1e9, runs: [] }]));
  assert.equal((await call(legacy, '/api/automations', { cookie: sid('L') })).data.automations[0].task, 'Old plain task');
  await call(legacy, '/api/automations', { method: 'POST', cookie: sid('L'), body: { task: 'New one', every: 'day' } });
  const sealed = legacy._m.get(`auto:${owner}`);
  assert.ok(!sealed.startsWith('['), 'the next save seals the whole list');
  const after = await call(legacy, '/api/automations', { cookie: sid('L') });
  assert.deepEqual(after.data.automations.map((a) => a.task).sort(), ['New one', 'Old plain task']);
});

test('secret rotation: CONNECT_SECRET_PREVIOUS opens a list sealed under the old secret, and the next save re-seals it under the new one', async () => {
  const env = makeEnv(); // sealed under 'test-automations-secret'
  await call(env, '/api/automations', { method: 'POST', cookie: sid('W'), body: { task: 'Rotate me', every: 'day' } });
  const rotated = { ...env, CONNECT_SECRET: 'rotated-new-secret', CONNECT_SECRET_PREVIOUS: 'test-automations-secret' };
  const read = await call(rotated, '/api/automations', { cookie: sid('W') });
  assert.equal(read.res.status, 200, 'the old secret still opens the list while it is configured');
  assert.equal(read.data.automations[0].task, 'Rotate me');
  const ownerKey = ownerKeys(env)[0];
  assert.equal(await open({ CONNECT_SECRET: 'rotated-new-secret' }, env._m.get(ownerKey)).then(() => false, () => true), true, 'not yet re-sealed by a read');
  await call(rotated, '/api/automations', { method: 'POST', cookie: sid('W'), body: { task: 'After rotation', every: 'day' } });
  const resealed = await open({ CONNECT_SECRET: 'rotated-new-secret' }, env._m.get(ownerKey));
  assert.deepEqual(resealed.map((a) => a.task).sort(), ['After rotation', 'Rotate me'], 'the next save seals under the new secret');
  const stillOld = await call({ ...env, CONNECT_SECRET: 'rotated-new-secret' }, '/api/automations', { cookie: sid('W') });
  assert.equal(stillOld.res.status, 200, 'with the new secret alone it opens');
  const wrongPrevious = await call({ ...env, CONNECT_SECRET: 'third-secret', CONNECT_SECRET_PREVIOUS: 'not-the-old-one' }, '/api/automations', { cookie: sid('W') });
  assert.equal(wrongPrevious.res.status, 503, 'a previous secret that does not match is still unreadable, not empty');
});

test('a list that cannot be opened is never read as empty or overwritten: 503 on read and write, the stored value is untouched; account deletion still removes it', async () => {
  const env = makeEnv();
  await call(env, '/api/automations', { method: 'POST', cookie: sid('U'), body: { task: 'Kept task', every: 'day' } });
  const key = ownerKeys(env)[0];
  const before = env._m.get(key);
  // CONNECT_SECRET rotated: the list cannot be opened, so neither a read nor a save may treat it as empty.
  const rotated = { ...env, CONNECT_SECRET: 'rotated-secret' };
  assert.equal((await call(rotated, '/api/automations', { cookie: sid('U') })).res.status, 503);
  const made = await call(rotated, '/api/automations', { method: 'POST', cookie: sid('U'), body: { task: 'New while rotated', every: 'day' } });
  assert.equal(made.res.status, 503);
  assert.match(made.data.error, /nothing was changed/);
  assert.equal(env._m.get(key), before, 'the stored value is untouched');
  // The cron skips such an owner instead of failing the tick.
  assert.equal(await auto.runDue(rotated), 0);
  assert.equal((await call(env, '/api/automations', { cookie: sid('U') })).data.automations[0].task, 'Kept task', 'the original secret still reads it');

  // Account deletion removes the unreadable value itself.
  await auto.clearAutomations(rotated, key.slice('auto:'.length));
  assert.equal(env._m.has(key), false);
});
