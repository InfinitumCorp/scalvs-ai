// A full localStorage must not silently stop saving.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let limit = Infinity;
let saved = null;
globalThis.localStorage = {
  getItem: () => saved,
  setItem: (_k, v) => { if (v.length > limit) throw new Error('QuotaExceededError'); saved = v; },
};
const store = await import('../src/store.js');

const run = (i, extra = {}) => ({ id: `run_${i}`, task: 't', status: 'completed', steps: [{ output: 'o', thinking: 'x'.repeat(2000) }], ...extra });

test('model thinking is dropped first, then only history past what sync keeps', () => {
  limit = Infinity;
  store.update((st) => { st.runs = [run('live', { status: 'awaiting_approval' }), ...Array.from({ length: 40 }, (_, i) => run(i))]; });
  limit = saved.length / 2;
  store.update((st) => { st.vault.unshift({ id: 'new', text: 'remember me', products: [] }); });
  let disk = JSON.parse(saved);
  assert.equal(disk.vault[0].text, 'remember me');
  assert.equal(disk.runs.length, 41);
  assert.equal(disk.runs[1].steps[0].thinking, undefined);
  assert.equal(disk.runs[1].steps[0].output, 'o');
  assert.ok(store.getState().runs[1].steps[0].thinking, 'the open page keeps it');

  limit = saved.length - 500;
  store.update((st) => { st.vault[0].text = 'changed'; });
  disk = JSON.parse(saved);
  assert.equal(disk.vault[0].text, 'changed');
  assert.deepEqual(disk.runs.map((r) => r.id).slice(0, 2), ['run_live', 'run_0']);
  assert.equal(disk.runs.length, 26);
});
