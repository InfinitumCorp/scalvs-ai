// Cross-device sync: server auth/revisions/sealing, the 3-way merge, and two devices end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncHandler } from '../api/sync.js';
import { sanitizeDoc, mergeDocs } from '../src/sync-doc.js';
import { createSync, tokenSubject, pick } from '../src/sync.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t); // the real verifier is covered in scalvs-agent.test.js

function makeEnv() {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}
const ORIGIN = 'https://scalvs.test';
const agent = (id, name, extra = {}) => ({ id, name, template: 'researcher', role: 'Researcher', instructions: '', tools: [], memory: true, approval: false, schedule: 'none', createdAt: 1, ...extra });

function client(handler, env) {
  return async (url, init = {}) => handler(new Request(ORIGIN + url, init), env);
}

test('needs a Cumulus ID; refuses cross-site writes', async () => {
  const env = makeEnv();
  const handle = createSyncHandler({ verify });
  assert.equal((await handle(new Request(`${ORIGIN}/api/sync`), env)).status, 401);
  const res = await handle(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { origin: 'https://evil.test', authorization: `Bearer ${tokenFor('cid_a')}` }, body: '{}' }), env);
  assert.equal(res.status, 403);
});

test('saves by version, answers 409 with the current copy, keeps accounts apart, seals at rest', async () => {
  const env = makeEnv();
  const handle = createSyncHandler({ verify });
  const call = (sub, method, body) => handle(new Request(`${ORIGIN}/api/sync`, {
    method, headers: { authorization: `Bearer ${tokenFor(sub)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  }), env).then(async (r) => ({ status: r.status, data: await r.json() }));

  assert.deepEqual((await call('cid_a', 'GET')).data, { doc: null, version: null, epoch: null, updatedAt: null });
  const doc = { agents: [agent('agt_1', 'Atlas', { secret: 'dropped' })], teams: [], vault: [{ id: 'mem_1', text: 'Private note', products: ['SCALVS.ai'] }], wallet: { sclv: 99 } };
  const first = await call('cid_a', 'POST', { doc, base: null });
  assert.equal(first.status, 200);
  assert.match(first.data.version, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(first.data.doc.agents[0].secret, undefined);
  assert.equal(first.data.doc.wallet, undefined);

  const stale = await call('cid_a', 'POST', { doc: { agents: [] }, base: null });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.version, first.data.version);
  assert.equal(stale.data.doc.agents[0].name, 'Atlas');
  const next = await call('cid_a', 'POST', { doc, base: first.data.version });
  assert.equal(next.status, 200);
  assert.notEqual(next.data.version, first.data.version);

  assert.equal((await call('cid_b', 'GET')).data.doc, null);
  assert.equal((await call('cid_a', 'POST', { doc })).status, 400); // no base

  for (const [k, v] of env._m) {
    assert.doesNotMatch(k, /cid_a/);
    assert.doesNotMatch(v, /Private note|Atlas/);
  }
});

test('rejects oversized saves', async () => {
  const env = makeEnv();
  const handle = createSyncHandler({ verify });
  const big = 'x'.repeat(300 * 1024);
  const res = await handle(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_a')}` }, body: JSON.stringify({ doc: { vault: [{ id: 'm', text: big }] }, base: null }) }), env);
  assert.equal(res.status, 413);
});

test('sanitizeDoc keeps shapes, drops bad ids and duplicates', () => {
  const out = sanitizeDoc({ agents: [agent('a1', 'A'), agent('a1', 'dup'), agent('bad id', 'X'), null], teams: [{ id: 't1', name: 'T', agentIds: ['a1', 'gone', 'no spaces!'] }, { id: 't2', agentIds: [] }], vault: [{ id: 'm1', text: '  ' }] });
  assert.deepEqual(out.agents.map((a) => a.name), ['A']);
  assert.deepEqual(out.teams, [{ id: 't1', name: 'T', agentIds: ['a1', 'gone'] }]);
  assert.deepEqual(out.vault, []);
});

test('mergeDocs: one-sided edits, adds and deletes merge by id; both-sided edits take the server', () => {
  const base = { agents: [agent('a1', 'One'), agent('a2', 'Two'), agent('a3', 'Three')] };
  const local = { agents: [agent('a1', 'One (mine)'), agent('a2', 'Two (mine)'), agent('a4', 'Local new')] }; // a3 deleted here
  const server = { agents: [agent('a1', 'One'), agent('a2', 'Two (server)'), agent('a3', 'Three'), agent('a5', 'Server new')] };
  const names = mergeDocs(local, server, base).agents.map((a) => a.name);
  assert.deepEqual(names, ['One (mine)', 'Two (server)', 'Server new', 'Local new']);

  // Deleted on the server, untouched here: gone. Deleted on the server but edited here: gone too (server wins).
  const merged = mergeDocs({ agents: [agent('a1', 'One')] }, { agents: [] }, { agents: [agent('a1', 'One')] });
  assert.deepEqual(merged.agents, []);
});

test('mergeDocs first sync: server copy plus this device\'s own items, minus untouched starters', () => {
  const isSeed = (k, x) => k === 'agents' && x.name === 'Atlas';
  const local = { agents: [agent('l1', 'Atlas'), agent('l2', 'My agent')] };
  const server = { agents: [agent('s1', 'Atlas'), agent('s2', 'Server agent')] };
  assert.deepEqual(mergeDocs(local, server, null, { isSeed }).agents.map((a) => a.id), ['s1', 's2', 'l2']);
});

function device(handler, env, sub, agents, storage = new Map()) {
  let state = { agents, teams: [], vault: [], runs: [], wallet: { sclv: 1 } };
  const listeners = new Set();
  const timers = [];
  const store = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };
  const s = createSync({
    getState: () => state,
    update: (fn) => { fn(state); listeners.forEach((l) => l(state)); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    token: () => tokenFor(sub),
    fetch: client(handler, env),
    storage: store,
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
  });
  return { s, get state() { return state; }, edit(fn) { fn(state); listeners.forEach((l) => l(state)); }, timers };
}

test('two devices: sign-in merges, edits flow both ways, conflicts merge', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_w', [agent('a1', 'Atlas')]);
  assert.equal(await laptop.s.pull(), 'synced');

  const phone = device(handler, env, 'cid_w', [agent('p1', 'Phone agent')]);
  assert.equal(await phone.s.pull(), 'synced');
  assert.deepEqual(phone.state.agents.map((a) => a.id), ['a1', 'p1']);
  assert.equal(phone.state.wallet.sclv, 1); // wallet untouched

  await laptop.s.pull();
  assert.deepEqual(laptop.state.agents.map((a) => a.id), ['a1', 'p1']);

  // Both edit before syncing: laptop renames a1, phone deletes p1 and adds p2.
  laptop.edit((st) => { st.agents[0].name = 'Atlas 2'; });
  phone.edit((st) => { st.agents = [st.agents[0], agent('p2', 'Second')]; });
  assert.ok(laptop.timers.length && phone.timers.length, 'edits schedule a save');
  assert.equal(await phone.s.flush(), 'synced');
  assert.equal(await laptop.s.flush(), 'synced'); // 409, merge, save
  assert.deepEqual(laptop.state.agents.map((a) => a.name), ['Atlas 2', 'Second']);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((a) => a.name), ['Atlas 2', 'Second']);
});

test('signed out: no requests', async () => {
  let calls = 0;
  const s = createSync({ getState: () => ({ agents: [] }), update() {}, subscribe: () => () => {}, token: () => null, fetch: async () => { calls++; }, storage: null });
  assert.equal(await s.pull(), 'signed-out');
  assert.equal(calls, 0);
  assert.equal(pick({ agents: 'nope' }).agents.length, 0);
});

test('if the server loses its copy, a device re-uploads everything instead of deleting it', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_z', [agent('a1', 'Atlas'), agent('a2', 'Mine')]);
  await laptop.s.pull();
  env._m.clear(); // e.g. CONNECT_SECRET rotated: the sealed record can't be read
  laptop.edit((st) => { st.agents[1].name = 'Mine 2'; });
  assert.equal(await laptop.s.flush(), 'synced');
  assert.deepEqual(laptop.state.agents.map((a) => a.name), ['Atlas', 'Mine 2']);
  const phone = device(handler, env, 'cid_z', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((a) => a.name), ['Atlas', 'Mine 2']);
});

test("a shared browser: the next account sees its own copy, never the previous account's items", async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const storage = new Map();
  const a = device(handler, env, 'cid_a', [agent('a1', 'A private')], storage);
  await a.s.pull();
  // B signs in on the same browser (same storage), with A's agents still on screen.
  const b = device(handler, env, 'cid_b', a.state.agents, storage);
  assert.equal(await b.s.pull(), 'synced');
  assert.deepEqual(b.state.agents, []); // B had no copy: starter (empty in this test), not A's agents
  const other = device(handler, env, 'cid_b', []);
  await other.s.pull();
  assert.ok(!other.state.agents.some((x) => x.name === 'A private'));
  // A signs back in: A's own copy comes back.
  const again = device(handler, env, 'cid_a', b.state.agents, storage);
  await again.s.pull();
  assert.deepEqual(again.state.agents.map((x) => x.name), ['A private']);
});

test('an edit made while a save is in flight survives the 409 merge', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const phone = device(handler, env, 'cid_f', [agent('a1', 'One')]);
  await phone.s.pull();
  const store = new Map();
  let laptopState = { agents: [], teams: [], vault: [] };
  let injected = false;
  const fetchWithTyping = async (url, init) => {
    if (init.method === 'POST' && !injected) { injected = true; laptopState.agents.push(agent('l3', 'Typed during save')); }
    return handler(new Request(ORIGIN + url, init), env);
  };
  const laptop = createSync({
    getState: () => laptopState, update: (fn) => fn(laptopState), subscribe: () => () => {},
    token: () => tokenFor('cid_f'), fetch: fetchWithTyping,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });
  await laptop.pull(); // laptop now has One, same version as the server
  phone.edit((st) => { st.agents.push(agent('p2', 'Phone new')); });
  await phone.s.flush(); // server moves on
  laptopState.agents[0] = { ...laptopState.agents[0], name: 'One (laptop)' };
  assert.equal(await laptop.push(), 'synced'); // 409 (phone saved), merge, save
  const names = laptopState.agents.map((x) => x.name);
  assert.deepEqual(names, ['One (laptop)', 'Phone new', 'Typed during save']);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((x) => x.name), names);
});

test('a restarted server record is never taken for the copy a device already has', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_r', [agent('a1', 'Laptop')]);
  await laptop.s.pull();
  env._m.clear(); // record lost
  const phone = device(handler, env, 'cid_r', [agent('p1', 'Phone')]);
  await phone.s.pull(); // the phone saves first into the empty record
  await laptop.s.pull(); // must merge, not skip
  assert.deepEqual(laptop.state.agents.map((x) => x.name).sort(), ['Laptop', 'Phone']);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((x) => x.name).sort(), ['Laptop', 'Phone']);
});

// A fake Durable Object namespace that runs the real SyncRecord class, one instance per name.
async function durableEnv() {
  const { SyncRecord } = await import('../api/_sync-store.js');
  const objects = new Map();
  const ns = {
    idFromName: (name) => name,
    get: (id) => {
      if (!objects.has(id)) {
        const data = new Map();
        objects.set(id, new SyncRecord({ storage: { get: async (k) => data.get(k), put: async (k, v) => { data.set(k, structuredClone(v)); } } }));
      }
      const obj = objects.get(id);
      return { fetch: (url, init) => obj.fetch(new Request(url, init)) };
    },
  };
  return { ...makeEnv(), SYNC_RECORD: ns, _objects: objects };
}

test('with the SYNC_RECORD Durable Object: the version check and write are one step, KV is not used', async () => {
  const env = await durableEnv();
  const handler = createSyncHandler({ verify });
  const a = device(handler, env, 'cid_d', [agent('a1', 'One')]);
  const b = device(handler, env, 'cid_d', [agent('b1', 'Two')]);
  await a.s.pull();
  await b.s.pull();
  await a.s.pull();
  assert.deepEqual(a.state.agents.map((x) => x.name), ['One', 'Two']);
  assert.equal(env._m.size, 0);
  assert.equal(env._objects.size, 1);

  // Two saves on the same base: exactly one wins, the other gets 409.
  const post = (doc, base) => handler(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_d')}` }, body: JSON.stringify({ doc, base }) }), env);
  const cur = await (await handler(new Request(`${ORIGIN}/api/sync`, { headers: { authorization: `Bearer ${tokenFor('cid_d')}` } }), env)).json();
  const results = await Promise.all([post({ agents: [agent('x', 'X')] }, cur.version), post({ agents: [agent('y', 'Y')] }, cur.version)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test('a copy that can no longer be opened (secret changed) is never overwritten: 503, nothing written, and it opens again with the old secret', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const original = env.CONNECT_SECRET;
  const laptop = device(handler, env, 'cid_s', [agent('a1', 'Kept')]);
  await laptop.s.pull();
  env.CONNECT_SECRET = 'rotated';
  const get = await handler(new Request(`${ORIGIN}/api/sync`, { headers: { authorization: `Bearer ${tokenFor('cid_s')}` } }), env);
  assert.equal(get.status, 503);
  laptop.edit((st) => { st.agents.push(agent('a2', 'New')); });
  assert.notEqual(await laptop.s.flush(), 'synced');
  env.CONNECT_SECRET = original;
  const phone = device(handler, env, 'cid_s', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((x) => x.name), ['Kept']);
});

test('a copy sealed under the previous CONNECT_SECRET opens during a rotation, and the next save re-seals it', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_p', [agent('a1', 'Kept')]);
  await laptop.s.pull();
  env.CONNECT_SECRET_PREVIOUS = env.CONNECT_SECRET;
  env.CONNECT_SECRET = 'rotated';
  const phone = device(handler, env, 'cid_p', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((x) => x.name), ['Kept']);
  phone.edit((st) => { st.agents.push(agent('a2', 'New')); });
  assert.equal(await phone.s.flush(), 'synced');
  // Once the previous secret is removed, the re-sealed copy still opens: it is under the new secret alone.
  delete env.CONNECT_SECRET_PREVIOUS;
  const after = device(handler, env, 'cid_p', []);
  await after.s.pull();
  assert.deepEqual(after.state.agents.map((x) => x.name), ['Kept', 'New']);
});

test('a copy sealed under a secret that is neither current nor previous is never read as empty or overwritten', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_q', [agent('a1', 'Kept')]);
  await laptop.s.pull();
  env.CONNECT_SECRET = 'rotated';
  env.CONNECT_SECRET_PREVIOUS = 'some-other-secret';
  const headers = { authorization: `Bearer ${tokenFor('cid_q')}`, 'content-type': 'application/json' };
  const get = await handler(new Request(`${ORIGIN}/api/sync`, { headers }), env);
  assert.equal(get.status, 503);
  assert.equal((await get.json()).doc, undefined);
  const post = await handler(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers, body: JSON.stringify({ doc: { agents: [agent('x', 'X')] }, base: null }) }), env);
  assert.equal(post.status, 503);
  const phone = device(handler, env, 'cid_q', []);
  assert.notEqual(await phone.s.pull(), 'synced');
  assert.deepEqual(phone.state.agents, []);
  env.CONNECT_SECRET = 'test-secret';
  delete env.CONNECT_SECRET_PREVIOUS;
  const back = device(handler, env, 'cid_q', []);
  await back.s.pull();
  assert.deepEqual(back.state.agents.map((x) => x.name), ['Kept']);
});

const runOf = (id, createdAt, extra = {}) =>({ id, title: 'Atlas', task: `Task ${id}`, status: 'completed', createdAt, finishedAt: createdAt + 5, current: 1, steps: [{ agentId: 'a1', name: 'Atlas', status: 'done', output: `Answer ${id}`, mode: 'live', thinking: 'not synced' }], attached: [], ...extra });

test('run history: finished runs follow the account; running, private and older-than-budget runs stay on the device', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_w', [agent('a1', 'Atlas')]);
  laptop.edit((st) => {
    st.runs = [
      runOf('r_live', 50, { status: 'running' }),
      runOf('r_priv', 40, { private: true }),
      runOf('r2', 20),
      runOf('r1', 10),
    ];
  });
  assert.equal(await laptop.s.pull(), 'synced');
  assert.deepEqual(laptop.state.runs.map((r) => r.id), ['r_live', 'r_priv', 'r2', 'r1']);
  assert.equal(laptop.state.runs.find((r) => r.id === 'r2').steps[0].thinking, 'not synced'); // its own copy kept

  const phone = device(handler, env, 'cid_w', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.runs.map((r) => r.id), ['r2', 'r1']);
  assert.equal(phone.state.runs[0].steps[0].output, 'Answer r2');
  assert.equal(phone.state.runs[0].steps[0].thinking, undefined);

  // The live run finishes on the laptop; the phone clears its history. Both changes merge.
  laptop.edit((st) => { st.runs[0].status = 'completed'; });
  phone.edit((st) => { st.runs = []; });
  await phone.s.flush();
  await laptop.s.flush();
  assert.deepEqual(laptop.state.runs.map((r) => r.id), ['r_live', 'r_priv']);
  await phone.s.pull();
  assert.deepEqual(phone.state.runs.map((r) => r.id), ['r_live']);
});

test('run history keeps the newest runs within its byte budget, the same cut everywhere', () => {
  const big = 'x'.repeat(7000);
  const runs = Array.from({ length: 40 }, (_, i) => runOf(`r${i}`, i + 1, { steps: [{ agentId: 'a', name: 'A', status: 'done', output: big }] }));
  const kept = sanitizeDoc({ runs }).runs;
  assert.ok(kept.length > 0 && kept.length < 25);
  assert.equal(kept[0].id, 'r39');
  assert.ok(JSON.stringify(kept).length <= 96 * 1024);
  assert.deepEqual(sanitizeDoc({ runs: [...runs].reverse() }).runs.map((r) => r.id), kept.map((r) => r.id));
  assert.equal(sanitizeDoc({ runs: Array.from({ length: 30 }, (_, i) => runOf(`s${i}`, i + 1)) }).runs.length, 25);
});

test('forecast history: finished forecasts and their ReportAgent chat follow the account; running ones stay', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const fc = (id, createdAt, status, extra = {}) => ({ id, createdAt, mode: 'live', job: { v: 1, status, question: `Q ${id}`, report: `Report ${id}`, ids: { sim: 's1' }, engine: 'conjure-local' }, chat: [], ...extra });
  const laptop = device(handler, env, 'cid_w', []);
  laptop.edit((st) => {
    st.forecasts = [
      fc('f_run', 30, 'running'),
      fc('f2', 20, 'completed', { chat: [{ role: 'user', content: 'Why?' }, { role: 'assistant', content: 'Because.' }], asking: false }),
      fc('f_big', 15, 'completed', { job: { status: 'completed', report: 'x'.repeat(50 * 1024) } }),
    ];
  });
  await laptop.s.pull();
  const phone = device(handler, env, 'cid_w', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.forecasts.map((f) => f.id), ['f2']);
  assert.deepEqual(phone.state.forecasts[0].job.ids, { sim: 's1' }); // job kept whole for the ReportAgent
  assert.equal(phone.state.forecasts[0].chat[1].content, 'Because.');
  assert.deepEqual(laptop.state.forecasts.map((f) => f.id), ['f_run', 'f2', 'f_big']);
});

test('review fixes: budget cut-offs never delete on other devices; one huge run does not empty history; history yields to a large Studio', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  const runs = Array.from({ length: 25 }, (_, i) => runOf(`r${i}`, i + 1));
  const a = device(handler, env, 'cid_w', []);
  a.edit((st) => { st.runs = runs.map((r) => ({ ...r })); });
  await a.s.pull();
  const b = device(handler, env, 'cid_w', []);
  await b.s.pull();
  assert.equal(b.state.runs.length, 25);
  b.edit((st) => { st.runs[24].steps[0].shot = 'local screenshot'; }); // r0, oldest
  await b.s.flush();
  // A adds a newer run: the server's copy drops r0, but B keeps it (it only fell out of the budget).
  a.edit((st) => { st.runs.unshift(runOf('r100', 1000)); });
  await a.s.flush();
  await b.s.pull();
  assert.ok(b.state.runs.some((r) => r.id === 'r0'));
  assert.ok(b.state.runs.some((r) => r.id === 'r100'));
  // A real delete inside the budget still reaches B.
  a.edit((st) => { st.runs = st.runs.filter((r) => r.id !== 'r10'); });
  await a.s.flush();
  await b.s.pull();
  assert.ok(!b.state.runs.some((r) => r.id === 'r10'));

  // A 12-step team run with long outputs is capped, not dropped, and doesn't empty history.
  const team = runOf('big', 5000, { task: 't'.repeat(4000), steps: Array.from({ length: 12 }, () => ({ agentId: 'a', name: 'A', status: 'done', output: 'o'.repeat(8000) })) });
  const kept = sanitizeDoc({ runs: [team, runOf('small', 10)] }).runs;
  assert.deepEqual(kept.map((r) => r.id), ['big', 'small']);
  assert.ok(Buffer.byteLength(JSON.stringify(kept[0])) < 26 * 1024);

  // Agents and vault near the cap: history takes only what's left, so the save stays under MAX_BYTES.
  const vault = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, text: 'v'.repeat(3900), products: ['SCALVS.ai'] }));
  const doc = sanitizeDoc({ vault, runs: Array.from({ length: 25 }, (_, i) => runOf(`h${i}`, i + 1, { steps: [{ agentId: 'a', name: 'A', status: 'done', output: 'x'.repeat(7000) }] })) });
  assert.ok(Buffer.byteLength(JSON.stringify(doc)) <= 256 * 1024 - 8 * 1024);
  assert.ok(doc.runs.length > 0);
});

test('a synced forecast\'s progress is always a number from 0 to 100', () => {
  const [f] = sanitizeDoc({ forecasts: [{ id: 'f1', createdAt: 1, mode: 'live', job: { status: 'completed', progress: '"><img src=x onerror=alert(1)>' }, chat: [] }] }).forecasts;
  assert.equal(f.job.progress, 0);
});

test('a failed save is retried with backoff until it goes through', async () => {
  const env = makeEnv();
  const handler = createSyncHandler({ verify });
  let fail = 2;
  const real = client(handler, env);
  const timers = [];
  let state = { agents: [agent('a1', 'Atlas')], teams: [], vault: [], runs: [] };
  const s = createSync({
    getState: () => state, update: (fn) => fn(state), subscribe: () => () => {},
    token: () => tokenFor('cid_r'),
    fetch: async (...args) => (fail-- > 0 ? new Response('{"error":"Too many requests"}', { status: 429 }) : real(...args)),
    storage: { getItem: () => null, setItem: () => {} },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {},
  });
  assert.equal(await s.pull(), 'error');
  assert.equal(timers.at(-1).ms, 15000);
  // Wait for each pass to finish (flush returns the in-flight pass), not for a fixed delay: a timed
  // wait made this test fail under load.
  timers.at(-1).fn(); await s.flush().catch(() => {});
  assert.equal(timers.at(-1).ms, 30000);
  timers.at(-1).fn(); await s.flush();
  assert.equal(s.status(), 'synced');
  const n = timers.length;
  await s.push();
  assert.equal(timers.length, n); // nothing more scheduled once synced
});

test('automation run history never enters the sync document (clear-history on the server is final)', () => {
  // Automations and their runs live only in the server record (api/automations.js). The sync document
  // keeps just its own collections, so a device holding old automation runs cannot bring them back.
  const doc = sanitizeDoc({
    automations: [{ id: 'a1', name: 'Digest', task: 'x', runs: [{ id: 'r1', ok: true, text: 'automation-run-output' }] }],
  });
  assert.equal('automations' in doc, false, 'no automations collection in the sync document');
  assert.equal(JSON.stringify(doc).includes('automation-run-output'), false, 'automation run output is not synced');
});

// Deleting the account (api/account.js) leaves a tombstone, and devices react to it. Store rules section 2:
// a device that still holds the deleted copy must not upload it again. Runs on the KV store and the Durable Object.
async function deletedAccountScenario(env) {
  const { syncStore, tombstoneOf } = await import('../api/_sync-store.js');
  const { recordKey } = await import('../api/sync.js');
  const handler = createSyncHandler({ verify });
  const get = async () => (await handler(new Request(`${ORIGIN}/api/sync`, { headers: { authorization: `Bearer ${tokenFor('cid_x')}` } }), env)).json();

  const laptop = device(handler, env, 'cid_x', [agent('a1', 'Atlas')]);
  await laptop.s.pull();
  const phone = device(handler, env, 'cid_x', []);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((a) => a.name), ['Atlas']);

  // The server deletes the account (same step as POST /api/account/delete).
  await syncStore(env).forget(await recordKey('cid_x'));
  const tomb = await get();
  assert.equal(tomb.doc, null);
  assert.equal(tomb.deleted, true);
  assert.equal(tomb.version, null);
  assert.equal(typeof tomb.epoch, 'string', 'the tombstone keeps the deleted copy\'s epoch');
  assert.equal(JSON.stringify(tomb).includes('Atlas'), false, 'the tombstone holds no content');
  // Forgetting again changes nothing (no new version, same tombstone).
  await syncStore(env).forget(await recordKey('cid_x'));
  assert.deepEqual(await get(), tomb);
  assert.ok(tombstoneOf(null).deleted === true && tombstoneOf({ epoch: 'e1' }).epoch === 'e1');

  // The phone still holds the copy: its late edit is refused as deleted, and it clears the copy instead.
  phone.edit((st) => { st.agents.push(agent('p9', 'Phone late')); });
  assert.equal(await phone.s.flush(), 'synced');
  assert.deepEqual(phone.state.agents, []);

  // The laptop pulls the deletion too and clears its copy.
  assert.equal(await laptop.s.pull(), 'synced');
  assert.deepEqual(laptop.state.agents, []);

  // A new save after the deletion starts the account again, and the deleted agent does not come back.
  laptop.edit((st) => { st.agents.push(agent('n1', 'Fresh')); });
  assert.equal(await laptop.s.flush(), 'synced');
  assert.equal((await get()).deleted, undefined);
  await phone.s.pull();
  assert.deepEqual(phone.state.agents.map((a) => a.name), ['Fresh']);
}

test('a deleted account: devices that held the copy clear it, and it does not come back (KV)', async () => {
  await deletedAccountScenario(makeEnv());
});

test('a deleted account: the same, with the SYNC_RECORD Durable Object', async () => {
  await deletedAccountScenario(await durableEnv());
});

test('a device that never held the deleted copy keeps its own items and starts the account from them', async () => {
  const env = makeEnv();
  const { syncStore } = await import('../api/_sync-store.js');
  const { recordKey } = await import('../api/sync.js');
  const handler = createSyncHandler({ verify });
  const laptop = device(handler, env, 'cid_y', [agent('a1', 'Atlas')]);
  await laptop.s.pull();
  await syncStore(env).forget(await recordKey('cid_y'));

  // A device that signed in only after the deletion: nothing synced here before.
  const other = device(handler, env, 'cid_y', [agent('o1', 'Typed while signed out')]);
  assert.equal(await other.s.pull(), 'synced');
  assert.deepEqual(other.state.agents.map((a) => a.name), ['Typed while signed out']);
  // The old laptop (which held the deleted copy) sees only the new account's items.
  await laptop.s.pull();
  assert.deepEqual(laptop.state.agents.map((a) => a.name), ['Typed while signed out']);
});

test('a save from a device holding an older copy is refused with deleted, not merged back', async () => {
  const env = makeEnv();
  const { syncStore } = await import('../api/_sync-store.js');
  const { recordKey } = await import('../api/sync.js');
  const handler = createSyncHandler({ verify });
  const save = (base, doc) => handler(new Request(`${ORIGIN}/api/sync`, {
    method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_z')}`, 'content-type': 'application/json' }, body: JSON.stringify({ base, doc }),
  }), env).then(async (r) => ({ status: r.status, data: await r.json() }));
  const first = await save(null, { agents: [agent('a1', 'Old')], teams: [], vault: [] });
  await syncStore(env).forget(await recordKey('cid_z'));
  const stale = await save(first.data.version, { agents: [agent('a1', 'Old'), agent('x', 'Stale edit')], teams: [], vault: [] });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.deleted, true);
  assert.equal(stale.data.doc, null);
  assert.equal(stale.data.epoch, first.data.epoch, 'the tombstone keeps the epoch of the copy it replaced');
  const fresh = await save(null, { agents: [agent('n1', 'New')], teams: [], vault: [] });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.epoch, first.data.epoch, 'a new record after a deletion reuses the epoch');
});
