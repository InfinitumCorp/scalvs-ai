// Saved searches: shared between tabs, and dropped on reset or an account switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSync } from '../src/sync.js';

const store = new Map();
let onStorage;
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.location = { hash: '#/search' };
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
globalThis.addEventListener = (type, fn) => { if (type === 'storage') onStorage = fn; };
const view = await import('../src/views/search.js');

const KEY = 'scalvs.search.v1';
const thread = (id, q) => ({ id, createdAt: 1, turns: [{ q, answer: 'a' }] });

test('searches saved by another tab show up here', () => {
  store.set(KEY, JSON.stringify([thread('other', 'asked in the other tab')]));
  onStorage({ key: KEY });
  assert.match(view.render(), /asked in the other tab/);
});

test('searches cleared in another tab are cleared here', () => {
  store.set(KEY, '[]');
  onStorage({ key: KEY });
  assert.doesNotMatch(view.render(), /asked in the other tab/);
  store.set(KEY, JSON.stringify([thread('other', 'asked in the other tab')]));
  onStorage({ key: KEY });
});

test('forgetSearches empties the page and storage', () => {
  view.forgetSearches();
  assert.equal(store.get(KEY), '[]');
  assert.doesNotMatch(view.render(), /asked in the other tab/);
});

test('signing in as another account drops what is kept outside the synced state', async () => {
  const meta = new Map([['scalvs.sync.v1', JSON.stringify({ cid: 'cid_first' })]]);
  let switches = 0;
  const token = `x.${Buffer.from(JSON.stringify({ sub: 'cid_second' })).toString('base64url')}.x`;
  const state = { agents: [], teams: [], vault: [], runs: [], forecasts: [] };
  const sync = createSync({
    getState: () => state,
    update: (fn) => fn(state),
    subscribe: () => () => {},
    token: () => token,
    fetch: async () => new Response(JSON.stringify({ doc: null, version: null, epoch: null, base: null })),
    storage: { getItem: (k) => meta.get(k) ?? [...meta.values()][0], setItem: (k, v) => { meta.clear(); meta.set(k, v); } },
    starter: () => ({ agents: [], teams: [], vault: [] }),
    onSwitch: () => { switches++; },
  });
  await sync.pull();
  assert.equal(switches, 1);
});
