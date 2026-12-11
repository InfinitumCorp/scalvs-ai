import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.location = { hash: '#/command' };
const { withoutTarget } = await import('../src/views/command.js');
const { startRun, inputsOf, stopRun } = await import('../src/runner.js');
const { getState } = await import('../src/store.js');

test('picking another agent drops the agent in the address, keeping an open run', () => {
  assert.equal(withoutTarget('#/command?agent=a1'), '#/command');
  assert.equal(withoutTarget('#/command?team=t1'), '#/command');
  assert.equal(withoutTarget('#/command?run=r1&agent=a1'), '#/command?run=r1');
});

test('a run keeps its attachments and personality for Regenerate', () => {
  globalThis.fetch = () => new Promise(() => {}); // the model never answers
  const files = [{ name: 'q3.txt', text: 'numbers' }];
  const { run } = startRun({ task: 'Summarize', agentIds: [getState().agents[0].id], opts: { files, images: [], personality: 'concise' } });
  assert.deepEqual(inputsOf(run.id), { files, images: [], personality: 'concise' });
  stopRun(run.id);
});
