import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => { memory.set(k, String(v)); },
  removeItem: (k) => { memory.delete(k); },
};

const remote = await import('../src/remote.js');
const { getState, update } = await import('../src/store.js');

const realFetch = globalThis.fetch;
afterEach(() => { remote.resetServicesForTests(); globalThis.fetch = realFetch; });

const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
const run = (id, extra = {}) => ({ id, task: `task ${id}`, status: 'completed', steps: [], ...extra });

async function connect(stored) {
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    if (!init) return Response.json({ ok: true, enabled: true, ...stored });
    posts.push(JSON.parse(init.body));
    return Response.json({ ok: true });
  };
  remote.setPushDelayForTests(0);
  remote.enableRemoteState();
  await remote.startRemoteSync();
  return posts;
}

test('a private chat is never uploaded with the cross-device state', async () => {
  const posts = await connect({ state: null });
  update((s) => { s.runs = [run('run_secret', { private: true }), run('run_open')]; });
  await wait();
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].state.runs.map((r) => r.id), ['run_open']);
  assert.equal(JSON.stringify(posts).includes('run_secret'), false);
  assert.deepEqual(getState().runs.map((r) => r.id), ['run_secret', 'run_open']); // still on screen

  // A change to the private chat alone is nothing to upload.
  update((s) => { s.runs[0].task = 'more secrets'; });
  await wait();
  assert.equal(posts.length, 1);
});

test('unchanged state is not written again; a real change is', async () => {
  const posts = await connect({ state: null });
  update((s) => { s.vault = [{ id: 'mem_1', text: 'one', products: [] }]; });
  await wait();
  update(() => {});
  await wait();
  assert.equal(posts.length, 1);
  update((s) => { s.vault[0].text = 'two'; });
  await wait();
  assert.equal(posts.length, 2);
});

test('loading the stored copy keeps open private chats and takes none from the store', async () => {
  update((s) => { s.runs = [run('run_here', { private: true })]; });
  const updatedAt = Date.now() + 60_000;
  const state = { ...getState(), updatedAt, runs: [run('run_old_private', { private: true }), run('run_stored')] };
  await connect({ updatedAt, state });
  assert.deepEqual(getState().runs.map((r) => r.id), ['run_here', 'run_stored']);
});

test('a damaged stored copy is repaired before the app uses it', async () => {
  const updatedAt = Date.now() + 120_000;
  const state = {
    ...getState(), updatedAt, wallet: null, plan: 'nope',
    agents: [null, { id: 'agt_1', name: 'Nova' }],
    runs: [null, run('run_bad', { task: 7, steps: [null] })],
  };
  await connect({ updatedAt, state });
  const got = getState();
  assert.equal(Number.isFinite(got.wallet.creditsUsed), true);
  assert.equal(got.plan in { free: 1, pro: 1, business: 1, enterprise: 1 }, true);
  assert.deepEqual(got.agents.map((a) => [a.id, a.tools]), [['agt_1', []]]);
  const pulled = got.runs.find((r) => r.id === 'run_bad');
  assert.deepEqual([pulled.task, pulled.steps], ['', []]);
});

test('a stored copy that lacks a list keeps the one in this browser', async () => {
  update((s) => { s.vault = [{ id: 'mem_local', text: 'kept', products: [] }]; });
  const updatedAt = Date.now() + 180_000;
  const { vault, ...state } = getState();
  await connect({ updatedAt, state: { ...state, updatedAt, agents: [{ id: 'agt_remote', name: 'Far', tools: [] }] } });
  assert.deepEqual(getState().agents.map((a) => a.id), ['agt_remote']);
  assert.deepEqual(getState().vault.map((m) => m.id), ['mem_local']);
});

test('private chats already in the stored copy are removed from it on load', async () => {
  // Older than this browser's copy and newer than it: the store is cleaned either way.
  for (const updatedAt of [1, Date.now() + 240_000]) {
    remote.resetServicesForTests();
    const state = { ...getState(), updatedAt, vault: [{ id: 'mem_far', text: 'far', products: [] }], runs: [run('run_old_private', { private: true }), run('run_stored')] };
    const posts = await connect({ updatedAt, state });
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].state, { ...state, runs: [run('run_stored')] }); // nothing else changes
    assert.equal(posts[0].updatedAt, updatedAt); // so it wins and loses against other copies as before
  }
});

test('a stored copy without private chats is not rewritten on load', async () => {
  const updatedAt = Date.now() + 300_000;
  const posts = await connect({ updatedAt, state: { ...getState(), updatedAt, runs: [run('run_stored')] } });
  await wait();
  assert.equal(posts.length, 0);
});

test('profileId makes a 32-hex id once, keeps it, and replaces a malformed stored one', () => {
  memory.delete('scalvs.profile');
  const id = remote.profileId();
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.equal(remote.profileId(), id);
  memory.set('scalvs.profile', 'not-an-id');
  const fresh = remote.profileId();
  assert.match(fresh, /^[a-f0-9]{32}$/);
  assert.equal(memory.get('scalvs.profile'), fresh);
});

test('adoptProfile refuses a bad id and leaves the stored profile alone', async () => {
  const before = remote.profileId();
  for (const bad of ['', 'abc', 'G'.repeat(32), null, undefined, 'A'.repeat(32)]) {
    assert.equal(await remote.adoptProfile(bad), false);
  }
  assert.equal(remote.profileId(), before);
});

test('adoptProfile stores a valid id and pulls that profile', async () => {
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return Response.json({ ok: true, enabled: false }); };
  remote.enableRemoteState();
  const id = 'ab'.repeat(16);
  assert.equal(await remote.adoptProfile(id), true);
  assert.equal(remote.profileId(), id);
  assert.ok(urls.some((u) => u.includes(`profile=${id}`)));
});

test('noteServiceFlags only turns services on, and ignores non-objects and non-true values', () => {
  remote.noteServiceFlags(null);
  remote.noteServiceFlags('x');
  remote.noteServiceFlags({ queue: 'yes', state: 1 });
  assert.equal(remote.queueEnabled(), false);
  assert.equal(remote.remoteStateEnabled(), false);
  remote.noteServiceFlags({ queue: true });
  assert.equal(remote.queueEnabled(), true);
  assert.equal(remote.remoteStateEnabled(), false);
  remote.noteServiceFlags({ queue: false, state: true });
  assert.equal(remote.queueEnabled(), true);
  assert.equal(remote.remoteStateEnabled(), true);
});

test('a stored copy older than this browser does not replace local state', async () => {
  update((s) => { s.runs = [run('run_local')]; });
  await connect({ state: { runs: [run('run_old')] }, updatedAt: 1 });
  assert.deepEqual(getState().runs.map((r) => r.id), ['run_local']);
});
