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
