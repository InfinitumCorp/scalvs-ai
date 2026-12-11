import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import catalogs from '../src/i18n/catalogs.js';
import { createI18n, LOCALES } from '../src/i18n/i18n.js';

const en = JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url)));

test('Russian is complete (ru.scalvs.app); other languages fall back to English per string', () => {
  const missing = Object.keys(en).filter((k) => !catalogs.ru?.[k]);
  assert.deepEqual(missing, []);
  for (const code of Object.keys(catalogs)) assert.ok(LOCALES.some((l) => l.code === code), `unknown catalog ${code}`);
});

test('translations keep their {n} placeholders', () => {
  for (const [code, cat] of Object.entries(catalogs)) {
    for (const [k, v] of Object.entries(cat)) {
      const ph = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
      assert.equal(ph(v), ph(k), `${code}: ${k}`);
    }
  }
});

test('Arabic switches the page to right-to-left', () => {
  const i18n = createI18n({ catalogs: { ...catalogs, ar: catalogs.ar ?? { 'New task': 'x' } }, locale: 'ar', autoApply: false });
  assert.equal(i18n.dir, 'rtl');
});

test('a page text naming an Object.prototype member is left as it is', () => {
  const i18n = createI18n({ catalogs, locale: 'ru' });
  for (const word of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(i18n.lookup(word), null, word);
    assert.equal(i18n.has(word), false, word);
    assert.equal(i18n.t(word), word, word);
  }
});

test('placeholder keys: a long text is not matched (polynomial backtracking), short ones still are', async () => {
  const { PATTERN_TEXT_MAX } = await import('../src/i18n/i18n.js');
  const i18n = createI18n({ catalogs, locale: 'ru', autoApply: false });
  const key = Object.keys(catalogs.ru).find((k) => k === 'Sold to {0}: {1} · your {2}%');
  assert.ok(key, 'the catalog still has the "Sold to" pattern key');
  assert.notEqual(i18n.lookup('Sold to advertisers: Shopping (12) · your 85%'), null);
  const long = 'Sold to x: y · your '.repeat(800); // 16,000 characters
  assert.ok(long.length > PATTERN_TEXT_MAX);
  const t0 = performance.now();
  assert.equal(i18n.lookup(long), null);
  assert.ok(performance.now() - t0 < 200, 'a long text is answered at once');
  const longest = Math.max(...Object.keys(catalogs.ru).filter((k) => /\{\d+\}/.test(k)).map((k) => k.length));
  assert.ok(longest * 4 < PATTERN_TEXT_MAX, 'the cap leaves room for every placeholder key and its values');
});
