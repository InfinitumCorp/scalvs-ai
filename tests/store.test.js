import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
const store = await import('../src/store.js');

test('seeds default state and persists updates to storage', () => {
  assert.equal(store.getState().plan, 'free');
  assert.equal(store.getState().agents.length, 2);
  store.update((s) => { s.plan = 'pro'; });
  assert.equal(JSON.parse(mem.get('scalvs.state.v1')).plan, 'pro');
});

test('subscribers are notified until they unsubscribe', () => {
  let n = 0;
  const off = store.subscribe(() => n++);
  store.update(() => {});
  off();
  store.update(() => {});
  assert.equal(n, 1);
});

test('monthly credits reset when the stored month is old', () => {
  store.update((s) => { s.wallet.creditMonth = '2000-01'; s.wallet.creditsUsed = 50; });
  const w = store.getState().wallet;
  assert.equal(w.creditsUsed, 0);
  assert.notEqual(w.creditMonth, '2000-01');
});

test('reset restores seed data but keeps billing and plan', () => {
  store.update((s) => { s.billing = { orgId: 'o1' }; s.plan = 'pro'; s.runs.push({ id: 'r' }); });
  store.reset();
  const s = store.getState();
  assert.deepEqual(s.billing, { orgId: 'o1' });
  assert.equal(s.plan, 'pro');
  assert.equal(s.runs.length, 0);
});

test('ledger keeps the newest 60 entries first', () => {
  store.update(() => { for (let i = 0; i < 70; i++) store.addLedger({ n: i }); });
  const l = store.getState().wallet.ledger;
  assert.equal(l.length, 60);
  assert.equal(l[0].n, 69);
});
