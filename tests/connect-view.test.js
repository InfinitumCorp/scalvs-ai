// src/views/connect.js: Connect buttons show from the built-in catalog before the connector list
// has loaded (or after it failed). A connect answer then must land, not throw a TypeError on null.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const toasts = [];
const el = () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, remove() {} });
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.location = { hash: '#/connect', href: '' };
globalThis.history = { replaceState() {} };
globalThis.window = {};
globalThis.requestAnimationFrame = () => {};
globalThis.document = {
  querySelectorAll: () => [],
  createElement: () => { const e = el(); Object.defineProperty(e, 'textContent', { set: (v) => toasts.push(v) }); return e; },
  body: { appendChild() {} },
};

// The list request never answers (still loading); connect answers with a connection.
globalThis.fetch = async (url, init = {}) => {
  if ((init.method || 'GET') === 'GET') return new Promise(() => {});
  if (String(url).endsWith('/connect')) {
    return { ok: true, status: 200, json: async () => ({ connection: { tools: [{ name: 'list_items', enabled: true, readOnly: true }] } }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

const view = await import('../src/views/connect.js');

function fakeRoot() {
  const handlers = {};
  return {
    handlers,
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    querySelector: () => null,
  };
}

test('connecting before the connector list loaded shows the connection, no TypeError toast', async () => {
  const root = fakeRoot();
  view.bind(root, () => {});
  const btn = { tagName: 'BUTTON', dataset: { action: 'connect', id: 'github' } };
  for (const fn of root.handlers.click) await fn({ target: { closest: () => btn } });
  assert.ok(!toasts.some((t) => /TypeError|Cannot (read|set)/.test(t)), `toasts: ${toasts.join(' | ')}`);
  assert.ok(toasts.some((t) => /connected$/.test(t)), `toasts: ${toasts.join(' | ')}`);
  assert.match(view.render(), /list_items|1 tool/);
});
