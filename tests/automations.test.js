// Server automations: owner isolation, cross-site refusal, run-now cooldown, fair cron rotation.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY']) delete process.env[k];
const auto = await import('../api/automations.js');

function makeEnv() {
  const m = new Map();
  return { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}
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
  const again = await call(env, `/api/automations/${id}/run`, { method: 'POST', cookie: sid('A') });
  assert.equal(again.res.status, 429);
  assert.ok(Number(again.res.headers.get('retry-after')) > 0);
  assert.equal((await call(env, `/api/automations/${id}/bogus`, { method: 'POST', cookie: sid('A'), body: { enabled: false } })).res.status, 405, 'an unknown action must not toggle');
  const paused = await call(env, `/api/automations/${id}`, { method: 'POST', cookie: sid('A'), body: { enabled: false } });
  assert.equal(paused.data.automation.enabled, false);
  assert.equal((await call(env, `/api/automations/${id}`, { method: 'DELETE', cookie: sid('A') })).data.ok, true);
  assert.equal(JSON.parse(env._m.get('auto:index')).length, 1, 'owners stay indexed (runDue skips empty lists)');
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
  const ranIds = () => owners.flatMap((o) => JSON.parse(env._m.get(`auto:${o}`)).filter((a) => a.runs.length).map((a) => a.id));
  assert.equal(await auto.runDue(env), auto.PER_TICK);
  const firstTick = ranIds();
  assert.equal(firstTick.length, auto.PER_TICK);
  assert.ok(!firstTick.some((id) => id.endsWith('-off')));
  assert.equal(await auto.runDue(env), 18 - auto.PER_TICK);
  assert.equal(ranIds().length, 18, 'every due automation ran within two ticks');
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
  // Read 1 is runDue loading the list; read 2 is storing the result after the model call.
  // The user deletes 'gone' in between.
  const get = env.CONNECT.get;
  let reads = 0;
  env.CONNECT.get = async (k) => {
    if (k === 'auto:d' && ++reads === 2) env._m.set('auto:d', JSON.stringify(JSON.parse(env._m.get('auto:d')).filter((a) => a.id !== 'gone')));
    return get(k);
  };
  assert.equal(await auto.runDue(env), 1);
  const list = JSON.parse(env._m.get('auto:d'));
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
  const stored = [...env._m.entries()].filter(([k]) => k.startsWith('auto:') && !k.startsWith('auto-moved')).flatMap(([, v]) => { try { return JSON.parse(v); } catch { return []; } }).filter((a) => a?.task === 'Morning brief');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].cid, 'cid_w3'); // from the verified token, not the body

  // A cookie-only (signed-out) automation never gets a cid.
  await call(env, '/api/automations', { method: 'POST', cookie: sid('Y'), body: { task: 'Signed out', every: 'day', cid: 'cid_w3' } });
  const out = [...env._m.values()].flatMap((v) => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } }).find((a) => a?.task === 'Signed out');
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
  const stored = () => [...env._m.entries()].filter(([k]) => k.startsWith('auto:') && !k.startsWith('auto-moved')).flatMap(([, v]) => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } });
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Planted on a shared computer', every: 'hour' } });
  const id = data.automation.id;
  const signed = (path, opts = {}) => auto.handle(new Request(ORIGIN + path, { method: opts.method || 'GET', headers: { authorization: 'Bearer w', cookie: `scalvs_sid=${sid('P')}`, origin: ORIGIN, ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined }), env).then((r) => r.json());
  const list = (await signed('/api/automations')).automations;
  assert.ok(list.some((a) => a.id === id));
  let moved = stored().find((a) => a.id === id);
  assert.equal(moved.cid, undefined);
  assert.equal(moved.fromBrowser, true);
  await signed(`/api/automations/${id}`, { method: 'POST', body: { enabled: false } });
  assert.equal(stored().find((a) => a.id === id).cid, undefined); // switching off isn't taking it on
  await signed(`/api/automations/${id}`, { method: 'POST', body: { enabled: true } });
  moved = stored().find((a) => a.id === id);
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

test('two people adding their first automation at once both stay on the cron (per-owner index keys)', async () => {
  const env = makeEnv();
  // Workers KV has list(); a lagging INDEX read (both requests see the old list) is the race.
  env.CONNECT.list = async ({ prefix = '' } = {}) => ({ keys: [...env._m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true });
  const get = env.CONNECT.get;
  let gate;
  const both = new Promise((r) => { gate = r; });
  let waiting = 0;
  env.CONNECT.get = async (k) => {
    const v = await get(k);
    if (k === 'auto:index' && ++waiting <= 2) { if (waiting === 2) gate(); await both; }
    return v;
  };
  const [a, b] = await Promise.all([
    call(env, '/api/automations', { method: 'POST', cookie: sid('R'), body: { task: 'First', every: 'hour' } }),
    call(env, '/api/automations', { method: 'POST', cookie: sid('S'), body: { task: 'Second', every: 'hour' } }),
  ]);
  assert.equal(a.res.status, 201); assert.equal(b.res.status, 201);
  env.CONNECT.get = get;
  assert.equal(JSON.parse(env._m.get('auto:index')).length, 1, 'the shared INDEX lost one owner (last write wins)');
  for (const k of [...env._m.keys()].filter((x) => /^auto:[^ic]/.test(x))) {
    const list = JSON.parse(env._m.get(k));
    for (const x of list) x.next = 0;
    env._m.set(k, JSON.stringify(list));
  }
  assert.equal(await auto.runDue(env), 2, 'both owners ran');
});

test('a JSON null body on the on/off switch is ignored (no TypeError / 500)', async () => {
  const env = makeEnv();
  const { data } = await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), body: { task: 'Check news', every: 'day' } });
  const res = await auto.handle(new Request(`${ORIGIN}/api/automations/${data.automation.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `scalvs_sid=${sid('A')}` }, body: 'null',
  }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).automation.enabled, true);
});

test('a cadence or Studio schedule naming an inherited property ("constructor", "toString") is not a real cadence', async () => {
  const env = makeEnv();
  const a = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Odd cadence', every: 'constructor' } });
  assert.equal(a.res.status, 201);
  assert.equal(a.data.automation.every, 'day');
  const b = await call(env, '/api/automations', { method: 'POST', cookie: sid('P'), body: { task: 'Array cadence', every: ['hour'] } });
  assert.equal(b.data.automation.every, 'day');
  // "constructor" is not hourly/daily/weekly: it removes (or never creates) the agent's automation.
  const s = await call(env, '/api/automations/agent/agt_p', { method: 'POST', cookie: sid('P'), body: { schedule: 'toString', agent: { name: 'P' } } });
  assert.equal(s.res.status, 200);
  assert.equal(s.data.automation, null);
  const list = (await call(env, '/api/automations', { cookie: sid('P') })).data.automations;
  assert.ok(!list.some((x) => x.agentId === 'agt_p'));
});

test('a stored list that is not an array, or holds null entries, does not break requests or the cron', async () => {
  const { sha256 } = await import('../api/_vault.js');
  const env = makeEnv();
  const owner = await sha256(`auto:${sid('N')}`);
  env._m.set(`auto:${owner}`, JSON.stringify([null, 7, { id: 'ok', task: 't', agent: {}, every: 'day', enabled: true, next: 0, runs: [] }]));
  env._m.set('auto:index', JSON.stringify([owner]));
  const got = await call(env, '/api/automations', { cookie: sid('N') });
  assert.equal(got.res.status, 200);
  assert.deepEqual(got.data.automations.map((a) => a.id), ['ok']);
  assert.equal((await call(env, '/api/automations/agent/ag1', { method: 'POST', cookie: sid('N'), body: { schedule: 'daily', agent: { name: 'A' } } })).res.status, 200);
  assert.equal((await call(env, '/api/automations/missing', { method: 'DELETE', cookie: sid('N') })).res.status, 404);
  assert.equal(await auto.runDue(env), 1);
  env._m.set(`auto:${owner}`, JSON.stringify({ id: 'not-a-list' }));
  const obj = await call(env, '/api/automations', { cookie: sid('N') });
  assert.equal(obj.res.status, 200);
  assert.deepEqual(obj.data.automations, []);
  assert.equal((await call(env, '/api/automations', { method: 'POST', cookie: sid('N'), body: { task: 'Fresh' } })).res.status, 201);
});

test('syncAgentSchedule: a failed reply whose error is not text (or a JSON null body) gives a readable message', async () => {
  const { syncAgentSchedule } = await import('../src/agent-schedule.js');
  const atlas = { id: 'agt_e', name: 'Atlas', schedule: 'none' };
  const reply = (body) => ({ fetch: async () => new Response(body, { status: 500, headers: { 'content-type': 'application/json' } }), token: () => null, hour: 7 });
  await assert.rejects(syncAgentSchedule(atlas, { ...atlas, schedule: 'daily' }, reply(JSON.stringify({ error: { code: 1 } }))), { message: 'Could not update the schedule (500)' });
  await assert.rejects(syncAgentSchedule(atlas, { ...atlas, schedule: 'daily' }, reply('null')), { message: 'Could not update the schedule (500)' });
  await assert.rejects(syncAgentSchedule(atlas, { ...atlas, schedule: 'daily' }, reply(JSON.stringify({ error: 'Too many automations' }))), { message: 'Too many automations' });
});

test('an automation paused while an earlier one is running does not run', async () => {
  const env = makeEnv();
  const base = { task: 't', agent: {}, every: 'day', hour: 9, enabled: true, next: 0, runs: [] };
  env._m.set('auto:index', JSON.stringify(['q']));
  env._m.set('auto:q', JSON.stringify([{ ...base, id: 'first' }, { ...base, id: 'second' }]));
  const { put } = env.CONNECT;
  let paused = false;
  env.CONNECT.put = async (k, v) => {
    // The first write marks "first" as running; the person pauses "second" right then.
    if (k === 'auto:q' && !paused) {
      paused = true;
      const list = JSON.parse(v);
      assert.ok(list[0].running, 'the run is marked before the model is called');
      list[1].enabled = false;
      return put(k, JSON.stringify(list));
    }
    return put(k, v);
  };
  assert.equal(await auto.runDue(env), 1);
  const [first, second] = JSON.parse(env._m.get('auto:q'));
  assert.equal(first.runs.length, 1);
  assert.equal(first.running, undefined);
  assert.equal(second.runs.length, 0);
});

test('a cadence changed while a run is in progress keeps its new run time', async () => {
  const env = makeEnv();
  env._m.set('auto:index', JSON.stringify(['c']));
  env._m.set('auto:c', JSON.stringify([{ id: 'a', task: 't', agent: {}, every: 'hour', hour: 9, enabled: true, next: 0, runs: [] }]));
  const rescheduled = Date.now() + 7 * 86400e3;
  // Read 3 is storing the result after the model call: the person picks weekly just before it.
  const get = env.CONNECT.get;
  let reads = 0;
  env.CONNECT.get = async (k) => {
    if (k === 'auto:c' && ++reads === 3) {
      const [a] = JSON.parse(env._m.get(k));
      env._m.set(k, JSON.stringify([{ ...a, every: 'week', next: rescheduled }]));
    }
    return get(k);
  };
  assert.equal(await auto.runDue(env), 1);
  const [a] = JSON.parse(env._m.get('auto:c'));
  assert.equal(a.every, 'week');
  assert.equal(a.next, rescheduled, 'the old hourly cadence must not overwrite it');
  assert.equal(a.runs.length, 1);
});

test('a saved list that cannot be opened (wrong or missing master key) is reported and kept, never overwritten', async () => {
  const { sha256 } = await import('../api/_vault.js');
  const env = makeEnv();
  const owner = await sha256(`auto:${sid('U')}`);
  // Sealed under a key this environment does not have.
  const stored = JSON.stringify({ sealed: Buffer.from('INF5 sealed under another master key').toString('base64url') });
  env._m.set(`auto:${owner}`, stored);
  env._m.set('auto:index', JSON.stringify([owner]));
  env.CONNECT_SECRET = 'test-only-secret';

  for (const [path, opts] of [
    ['/api/automations', {}],
    ['/api/automations', { method: 'POST', body: { task: 'New task' } }],
    ['/api/automations/agent/agt_u', { method: 'POST', body: { schedule: 'daily', agent: { name: 'U' } } }],
  ]) {
    const { res, data } = await call(env, path, { ...opts, cookie: sid('U') });
    assert.equal(res.status, 503);
    assert.match(data.error, /could not be read/i);
  }
  assert.equal(await auto.runDue(env), 0);
  assert.equal(env._m.get(`auto:${owner}`), stored, 'the sealed list is untouched');

  // Signing in from that browser still works, and leaves the unreadable browser list where it is.
  auto.useCidVerifier(async () => 'person-u');
  try {
    const res = await auto.handle(new Request(`${ORIGIN}/api/automations`, { headers: { authorization: 'Bearer t', cookie: `scalvs_sid=${sid('U')}` } }), env);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).automations, []);
  } finally { auto.useCidVerifier(null); }
  assert.equal(env._m.get(`auto:${owner}`), stored);
});

test('an hourly automation runs every hour on the 15-minute cron, not every 75 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 2, 10, 7) });
  const env = makeEnv();
  const { put } = env.CONNECT;
  env.CONNECT.put = async (k, v) => { t.mock.timers.tick(1000); return put(k, v); }; // a run takes a while
  await call(env, '/api/automations', { method: 'POST', cookie: sid('A'), body: { task: 'Hourly check', every: 'hour' } });
  const ranAt = [];
  for (let tick = Date.UTC(2026, 11, 2, 10, 15); tick <= Date.UTC(2026, 11, 2, 14, 15); tick += 15 * 60e3) {
    t.mock.timers.setTime(tick);
    if (await auto.runDue(env)) ranAt.push(new Date(tick).toISOString().slice(11, 16));
  }
  assert.deepEqual(ranAt, ['11:15', '12:15', '13:15', '14:15']);
});

test('an hourly automation that is long overdue runs once, then waits a full hour (no catch-up burst)', async () => {
  const env = makeEnv();
  const list = [{ id: 'late', task: 't', agent: { name: 'A' }, mode: 'auto', every: 'hour', enabled: true, next: Date.now() - 5 * 3600e3, runs: [] }];
  env._m.set('auto:o1', JSON.stringify(list));
  env._m.set('auto:index', JSON.stringify(['o1']));
  const before = Date.now();
  assert.equal(await auto.runDue(env), 1);
  assert.ok(JSON.parse(env._m.get('auto:o1'))[0].next >= before + 3600e3);
  assert.equal(await auto.runDue(env), 0);
});
