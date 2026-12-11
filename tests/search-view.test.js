// src/views/search.js: saved threads and streamed sources are untrusted shapes; links stay http(s).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const saved = [
  { id: 'bad' }, null, { id: 'q', turns: 'x' },
  { id: 't1', turns: [null, {
    q: 'Q', queries: 'not a list', related: { a: 1 },
    sources: [{ n: '<img src=x onerror=alert(1)>', url: 'javascript:alert(1)', site: 's', title: 'T' }, 'junk'],
    answer: 'See [docs](https://x.example/a[1]) and [1].',
  }] },
];
globalThis.localStorage = { getItem: () => JSON.stringify(saved), setItem: () => {} };
globalThis.location = { hash: '#/search?t=t1' };
const view = await import('../src/views/search.js');

test('a saved thread with odd shapes renders; source links are http(s) only and escaped', () => {
  const html = view.render();
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /href="#"/);
  // The [1] inside the markdown link's href is left alone; the one in the text becomes a citation.
  assert.match(html, /href="https:\/\/x\.example\/a\[1\]"/);
  assert.equal((html.match(/class="cite"/g) || []).length, 1);
});

test('the home view renders even when saved threads were broken', () => {
  globalThis.location.hash = '#/search';
  assert.doesNotThrow(() => view.render());
});
