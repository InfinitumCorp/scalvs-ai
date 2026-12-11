// src/store.js: a saved copy with missing or wrong-typed fields loads instead of stopping the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const saved = { plan: 'toString', wallet: null, runs: 'oops', agents: { a: 1 }, forecasts: null, connections: 5, geoRouting: true };
globalThis.localStorage = { getItem: () => JSON.stringify(saved), setItem: () => {} };
const store = await import('../src/store.js');

test('a corrupted saved state still boots with usable defaults', () => {
  const st = store.getState();
  assert.equal(st.plan, 'free');
  assert.ok(Array.isArray(st.runs) && Array.isArray(st.agents) && Array.isArray(st.forecasts));
  assert.equal(st.wallet.creditsUsed, 0);
  assert.ok(Array.isArray(st.wallet.ledger));
  assert.equal(st.geoRouting, true, 'good fields are kept');
  store.addLedger({ kind: 'test' });
  assert.equal(store.getState().wallet.ledger.length, 1);
  assert.equal(store.plan().label.length > 0, true);
});

test('normalizeSaved keeps valid data and fills only what is missing or broken', () => {
  const out = store.normalizeSaved({ plan: 'free', runs: [{ id: 'r1', steps: [] }], wallet: { creditsUsed: 30, ledger: 'x', exchange: 'bad' } });
  assert.deepEqual(out.runs, [{ id: 'r1', task: '', steps: [] }]);
  assert.equal(out.wallet.creditsUsed, 30);
  assert.deepEqual(out.wallet.ledger, []);
  assert.equal(out.wallet.exchange, undefined);
  assert.ok(Array.isArray(out.vault) && out.vault.length > 0);
  assert.equal(store.normalizeSaved([1, 2]).plan, 'free');
  assert.equal(store.normalizeSaved(null).plan, 'free');
});

test('non-object agents, teams and vault entries are dropped and their lists filled in (renders walk them)', () => {
  const out = store.normalizeSaved({
    agents: [null, 'x', { id: 'a1', name: 'A' }, { id: 'a2', tools: ['web'] }],
    teams: [7, { id: 't1', name: 'T' }],
    vault: [null, { id: 'm1', text: 'hi', products: 'SCALVS.ai' }],
  });
  assert.deepEqual(out.agents, [{ id: 'a1', name: 'A', tools: [], schedule: 'none' }, { id: 'a2', tools: ['web'], schedule: 'none' }]);
  assert.deepEqual(out.teams, [{ id: 't1', name: 'T', agentIds: [] }]);
  assert.deepEqual(out.vault, [{ id: 'm1', text: 'hi', products: [] }]);
});

test('saved agents keep a Studio schedule and text tool names only (card showed "runs " for a missing one)', () => {
  const out = store.normalizeSaved({ agents: [{ id: 'a1', schedule: 'daily', tools: ['Web search', null, 3] }, { id: 'a2', schedule: 'constructor', tools: [] }, { id: 'a3', tools: [] }] });
  assert.deepEqual(out.agents.map((a) => a.schedule), ['daily', 'none', 'none']);
  assert.deepEqual(out.agents[0].tools, ['Web search']);
});

test('vault entries without text are dropped (Connect, runs and forecasts read m.text)', () => {
  const out = store.normalizeSaved({ vault: [{ id: 'm1', products: [] }, { id: 'm2', text: 5, products: [] }, { id: 'm3', text: 'kept', products: ['SCALVS.ai'] }] });
  assert.deepEqual(out.vault.map((m) => m.id), ['m3']);
});

test('non-object wallet ledger entries are dropped (the Earnings table reads each one)', () => {
  const out = store.normalizeSaved({ wallet: { ledger: [null, 3, { id: 'tx1', at: 1, note: 'n', amount: 1, unit: 'SCLV' }] } });
  assert.deepEqual(out.wallet.ledger.map((t) => t.id), ['tx1']);
});

test('runs without a steps list are dropped and non-object steps removed (the credit reserve walks them at boot)', () => {
  const out = store.normalizeSaved({ runs: [{ id: 'r1' }, null, { id: 'r2', status: 'running', steps: [null, { status: 'queued' }] }] });
  assert.deepEqual(out.runs.map((r) => r.id), ['r2']);
  assert.deepEqual(out.runs[0].steps, [{ status: 'queued' }]);
});

test('forecast chat keeps only user/assistant messages with text (the chat view reads m.role / m.content of each)', () => {
  const chat = [null, 'hi', { role: 'user', content: 'Why?' }, { role: 'system', content: 'x' }, { role: 'assistant', content: { a: 1 } }, { role: 'assistant', content: 'Because.' }];
  const out = store.normalizeSaved({ forecasts: [{ id: 'fc1', job: { status: 'done' }, chat }] });
  assert.deepEqual(out.forecasts[0].chat, [{ role: 'user', content: 'Why?' }, { role: 'assistant', content: 'Because.' }]);
});

test('a saved run reads task, step name/output as text and attached as a list of names (Command and Remember slice them)', () => {
  const out = store.normalizeSaved({ runs: [{ id: 'r1', task: 7, attached: 'a.txt', steps: [{ name: null, output: { x: 1 }, status: 'done' }, { name: 'B', output: 'ok' }] }, { id: 'r2', task: 't', attached: ['a.txt', 3], steps: [] }] });
  assert.equal(out.runs[0].task, '');
  assert.deepEqual(out.runs[0].attached, []);
  assert.deepEqual(out.runs[0].steps, [{ name: '', output: '', status: 'done' }, { name: 'B', output: 'ok' }]);
  assert.deepEqual(out.runs[1].attached, ['a.txt']);
  assert.equal('attached' in store.normalizeSaved({ runs: [{ id: 'r3', task: 't', steps: [] }] }).runs[0], false);
});

test('a credit month that is not "YYYY-MM" text restarts at this month, so monthly credits can reset', () => {
  const out = store.normalizeSaved({ wallet: { creditMonth: 202501, creditsUsed: 99 } });
  assert.equal(out.wallet.creditMonth, undefined);
  assert.equal(store.normalizeSaved({ wallet: { creditMonth: '2025-01' } }).wallet.creditMonth, '2025-01');
});
