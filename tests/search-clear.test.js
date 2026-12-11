// Clear on the search page also stops a search that is still running.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.location = { hash: '#/search' };
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
let signal;
globalThis.fetch = (url, init) => {
  signal = init.signal;
  return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
};
const view = await import('../src/views/search.js');

test('Clear while a search runs aborts it and leaves no threads', async () => {
  const handlers = {};
  const root = { addEventListener: (type, fn) => { handlers[type] = fn; } };
  view.bind(root, () => {});
  const button = (dataset) => ({ closest: () => ({ dataset }) });
  handlers.click({ target: button({ action: 'ask', q: 'what is new' }) });
  assert.ok(signal && !signal.aborted, 'the search started');
  location.hash = '#/search';
  handlers.click({ target: button({ action: 'clear' }) });
  assert.equal(signal.aborted, true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(store.get('scalvs.search.v1'), '[]');
  assert.doesNotMatch(view.render(), /what is new/);
});
