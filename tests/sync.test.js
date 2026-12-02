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

test('saves by revision, answers 409 with the current copy, keeps accounts apart, seals at rest', async () => {
  const env = makeEnv();
  const handle = createSyncHandler({ verify });
  const call = (sub, method, body) => handle(new Request(`${ORIGIN}/api/sync`, {
    method, headers: { authorization: `Bearer ${tokenFor(sub)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  }), env).then(async (r) => ({ status: r.status, data: await r.json() }));

  assert.deepEqual((await call('cid_a', 'GET')).data, { doc: null, rev: 0, updatedAt: null });
  const doc = { agents: [agent('agt_1', 'Atlas', { secret: 'dropped' })], teams: [], vault: [{ id: 'mem_1', text: 'Private note', products: ['SCALVS.ai'] }], wallet: { sclv: 99 } };
  const first = await call('cid_a', 'POST', { doc, baseRev: 0 });
  assert.equal(first.status, 200);
  assert.equal(first.data.rev, 1);
  assert.equal(first.data.doc.agents[0].secret, undefined);
  assert.equal(first.data.doc.wallet, undefined);

  const stale = await call('cid_a', 'POST', { doc: { agents: [] }, baseRev: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.rev, 1);
  assert.equal(stale.data.doc.agents[0].name, 'Atlas');

  assert.equal((await call('cid_b', 'GET')).data.doc, null);
  assert.equal((await call('cid_a', 'POST', { doc })).status, 400); // no baseRev

  for (const [k, v] of env._m) {
    assert.doesNotMatch(k, /cid_a/);
    assert.doesNotMatch(v, /Private note|Atlas/);
  }
});

test('rejects oversized saves', async () => {
  const env = makeEnv();
  const handle = createSyncHandler({ verify });
  const big = 'x'.repeat(300 * 1024);
  const res = await handle(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_a')}` }, body: JSON.stringify({ doc: { vault: [{ id: 'm', text: big }] }, baseRev: 0 }) }), env);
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
