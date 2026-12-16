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

test('a private chat cannot be turned into an automation, which would save its task on the server', async () => {
  const { createAutomation } = await import('../src/grok.js');
  const { render } = await import('../src/views/command.js');
  const { update } = await import('../src/store.js');
  const calls = [];
  let asked = 0;
  globalThis.fetch = async (url) => { calls.push(url); return new Response('{}'); };
  globalThis.window = { prompt: () => { asked++; return 'day'; } };
  const toasts = [];
  globalThis.document = { querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, remove() {}, classList: { add() {}, remove() {} } }), body: { appendChild: (el) => toasts.push(el.textContent) } };
  globalThis.requestAnimationFrame = () => {};
  const chat = (id, priv) => ({ id, task: 'my secret plan', title: 't', status: 'completed', private: priv, createdAt: Date.now(), steps: [{ agentId: 'a', name: 'Atlas', status: 'done', output: 'answer' }] });
  update((s) => { s.runs.unshift(chat('run_private', true), chat('run_open', undefined)); });

  location.hash = '#/command?run=run_private';
  const hidden = render();
  assert.match(hidden, /data-action="copy" data-id="run_private"/);
  assert.doesNotMatch(hidden, /data-action="automate"/);
  location.hash = '#/command?run=run_open';
  assert.match(render(), /data-action="automate" data-id="run_open"/);

  await createAutomation(chat('run_private', true));
  assert.equal(asked, 0);
  assert.deepEqual(toasts, ['Private chats cannot be automated']);
  assert.deepEqual(calls.filter((u) => String(u).includes('automations')), []);
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.requestAnimationFrame;
});

test('nothing from a private chat reaches a forecast or a saved run', async () => {
  const { render, bind } = await import('../src/views/command.js');
  const { takeDraft } = await import('../src/forecaster.js');
  const { update } = await import('../src/store.js');
  const toasts = [];
  const realFormData = globalThis.FormData;
  globalThis.fetch = () => new Promise(() => {}); // the model never answers
  globalThis.document = { querySelectorAll: () => [], createElement: () => ({ setAttribute() {}, remove() {}, classList: { add() {}, remove() {} } }), body: { appendChild: (el) => toasts.push(el.textContent) } };
  globalThis.requestAnimationFrame = () => {};
  const listeners = {};
  bind({ addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), querySelector: () => null }, () => {});
  const send = (task) => {
    const agent = getState().agents[0].id;
    globalThis.FormData = class { get(name) { return name === 'task' ? task : `agent:${agent}`; } };
    for (const fn of listeners.submit) fn({ target: { id: 'run-form' }, preventDefault() {} });
  };
  const click = (dataset) => {
    for (const fn of listeners.click) fn({ target: { closest: (sel) => (sel === '[data-action]' ? { dataset } : null) } });
  };
  const chat = (id, status) => ({ id, task: 'my secret plan', title: 't', status, private: true, createdAt: Date.now(), steps: [{ agentId: 'a', name: 'Atlas', status: 'done', output: 'secret answer' }] });
  update((s) => { s.runs.unshift(chat('run_done_p', 'completed'), chat('run_busy_p', 'running')); });
  takeDraft();

  location.hash = '#/command?run=run_done_p';
  assert.doesNotMatch(render(), /data-action="forecast"/);
  click({ action: 'forecast', id: 'run_done_p', step: '0' });
  send('@conjure will my secret plan work?');
  assert.equal(takeDraft(), null);
  assert.equal(location.hash, '#/command?run=run_done_p');
  assert.deepEqual(toasts, ['Private chats cannot be forecast', 'Private chats cannot be forecast']);

  // While the open private chat is still working, the next message has no parent but stays private.
  location.hash = '#/command?run=run_busy_p';
  send('more about my secret plan');
  const sent = getState().runs.find((r) => r.task === 'more about my secret plan');
  assert.equal(sent.private, true);
  assert.equal(sent.parentId, undefined);
  stopRun(sent.id);

  globalThis.FormData = realFormData;
  delete globalThis.document;
  delete globalThis.requestAnimationFrame;
});
