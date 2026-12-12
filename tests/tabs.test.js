// Two tabs of the app share one localStorage: neither may fail the other's work or undo its saves.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const disk = new Map();
globalThis.localStorage = {
  getItem: (k) => disk.get(k) ?? null,
  setItem: (k, v) => disk.set(k, String(v)),
};
const KEY = 'scalvs.state.v1';
const store = await import('../src/store.js');
const runner = await import('../src/runner.js');
const forecaster = await import('../src/forecaster.js');
const { runLock, forecastLock } = await import('../src/tab-locks.js');

const saved = () => JSON.parse(disk.get(KEY));
// What another tab does: read the saved state, change it, write it back.
const otherTab = (change) => { const s = saved(); change(s); disk.set(KEY, JSON.stringify(s)); };
const runningRun = (id, extra = {}) => ({ id, task: 't', status: 'running', createdAt: 1, current: 0, steps: [{ agentId: 'a', status: 'running', output: '' }], ...extra });
const byId = (list, id) => list.find((x) => x.id === id);
// Web Locks (navigator.locks) exist in browsers and in Node 24+, not in Node 22: the lock tests need them.
const noLocks = globalThis.navigator?.locks ? false : 'needs Web Locks (navigator.locks): Node 24+';
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()); };
// Holds a lock the way a second tab would.
async function holdElsewhere(name) {
  let release;
  await new Promise((granted) => {
    navigator.locks.request(name, () => { granted(); return new Promise((r) => { release = r; }); });
  });
  return release;
}

test('a save builds on what another tab saved instead of replacing it', () => {
  store.update(() => {});
  otherTab((s) => s.vault.push({ id: 'theirs', text: 'from the other tab', products: [] }));
  store.update((st) => { st.vault.push({ id: 'mine', text: 'from this tab', products: [] }); });
  assert.ok(byId(saved().vault, 'theirs'));
  assert.ok(byId(saved().vault, 'mine'));
});

test('private chats are never written to storage and survive another tab saving', () => {
  store.update((st) => { st.runs.unshift(runningRun('secret', { status: 'completed', private: true, task: 'do not save me' })); });
  assert.doesNotMatch(disk.get(KEY), /do not save me/);
  otherTab((s) => s.runs.unshift(runningRun('theirs_done', { status: 'completed' })));
  store.refresh();
  assert.ok(byId(store.getState().runs, 'secret'));
  assert.ok(byId(store.getState().runs, 'theirs_done'));
});

test('a run another tab is working on is left alone; once that tab is gone it is failed', { skip: noLocks }, async () => {
  const release = await holdElsewhere(runLock('busy'));
  store.update((st) => { st.runs.unshift(runningRun('busy')); });
  await runner.recoverInterrupted();
  assert.equal(byId(store.getState().runs, 'busy').status, 'running');
  release();
  await new Promise((r) => setTimeout(r, 10));
  await runner.recoverInterrupted();
  assert.equal(byId(store.getState().runs, 'busy').status, 'failed');
});

test('a running run holds its lock until it ends, and Stop in another tab ends the request here', { skip: noLocks }, async () => {
  let signal;
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    signal = init.signal;
    signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')));
  });
  const { run } = runner.startRun({ task: 'Draft', agentIds: [store.getState().agents[0].id] });
  const claimed = async () => (await navigator.locks.query()).held.some((l) => l.name === runLock(run.id));
  await until(() => signal);
  assert.ok(await claimed());
  otherTab((s) => { const r = byId(s.runs, run.id); r.status = 'stopped'; r.steps[0].status = 'stopped'; });
  store.refresh();
  assert.ok(signal.aborted);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await claimed(), false);
  assert.equal(byId(saved().runs, run.id).status, 'stopped');
});

test('a demo forecast another tab is running is not stopped by this one', { skip: noLocks }, async () => {
  const job = { status: 'running', step: 'run_wait', question: 'q', seed: 's' };
  const release = await holdElsewhere(forecastLock('fc_other'));
  store.update((st) => { st.forecasts.unshift({ id: 'fc_other', mode: 'demo', createdAt: 1, job, chat: [] }); });
  await forecaster.resumeForecasts();
  assert.equal(byId(store.getState().forecasts, 'fc_other').job.status, 'running');
  release();
  await new Promise((r) => setTimeout(r, 10));
  await forecaster.resumeForecasts();
  assert.equal(byId(store.getState().forecasts, 'fc_other').job.status, 'stopped');
});

test('a new @search or @scalvs run is not cancelled by a save another tab made just before', () => {
  for (const start of [runner.startSearchRun, runner.startScalvsAgentRun]) {
    let signal;
    globalThis.fetch = (_url, init) => { signal = init.signal; return new Promise(() => {}); };
    otherTab((s) => s.vault.push({ id: `unseen_${s.vault.length}`, text: 'saved elsewhere', products: [] }));
    const { run } = start({ task: 'question', token: 't' });
    assert.equal(signal.aborted, false);
    runner.stopRun(run.id);
    assert.ok(signal.aborted);
  }
});
