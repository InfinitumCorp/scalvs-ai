// src/views/earnings.js: bind runs on every visit to the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.location = { hash: '#/earnings', origin: 'https://scalvs.test' };
globalThis.fetch = () => new Promise(() => {}); // the catalog never answers
let pageshow = 0;
globalThis.addEventListener = (type) => { if (type === 'pageshow') pageshow++; };
const view = await import('../src/views/earnings.js');

test('visiting Earnings again does not add another pageshow listener', () => {
  const root = { addEventListener: () => {} };
  view.bind(root);
  view.bind(root);
  view.bind(root);
  assert.equal(pageshow, 1);
});
