// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, bearer, readCapped, configuredSecret, publicHttpsUrl } from '../src/mil/guards.js';

test('cleanText strips control characters, trims and caps length', () => {
  assert.equal(cleanText('  a\u0000b\u0007c\u007F  ', 10), 'abc');
  assert.equal(cleanText('line1\nline2\ttab', 50), 'line1\nline2\ttab');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(42, 5), '');
  assert.equal(cleanText(null, 5), '');
});

test('bearer accepts only a well-formed token of 16-256 characters', () => {
  const req = (auth) => new Request('https://x.test/', auth == null ? {} : { headers: { authorization: auth } });
  const token = 'abcdefghijklmnop';
  assert.equal(bearer(req(`Bearer ${token}`)), token);
  assert.equal(bearer(req(`bearer ${token}`)), token);
  assert.equal(bearer(req(`  Bearer ${token}  `)), token);
  assert.equal(bearer(req('Bearer short')), '');
  assert.equal(bearer(req(`Bearer ${'a'.repeat(257)}`)), '');
  assert.equal(bearer(req(`Basic ${token}`)), '');
  assert.equal(bearer(req(`Bearer ${token} extra`)), '');
  assert.equal(bearer(req(null)), '');
  assert.equal(bearer(null), '');
});

test('readCapped returns the text, or null once the body passes the cap', async () => {
  assert.equal(await readCapped(new Response('hello'), 5), 'hello');
  assert.equal(await readCapped(new Response('hello!'), 5), null);
  assert.equal(await readCapped(new Response(''), 5), '');
  assert.equal(await readCapped(null, 5), null);
  // Multi-chunk body: the running total is what counts.
  const chunked = () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('abc')); c.enqueue(new TextEncoder().encode('def')); c.close(); },
  }));
  assert.equal(await readCapped(chunked(), 6), 'abcdef');
  assert.equal(await readCapped(chunked(), 5), null);
  // No stream reader: falls back to text().
  assert.equal(await readCapped({ text: async () => 'abc' }, 3), 'abc');
  assert.equal(await readCapped({ text: async () => 'abcd' }, 3), null);
  assert.equal(await readCapped({}, 3), '');
});

test('configuredSecret and publicHttpsUrl reject lookalikes', () => {
  assert.equal(configuredSecret('a'.repeat(15)), null);
  assert.equal(configuredSecret('a'.repeat(16)), 'a'.repeat(16));
  assert.equal(configuredSecret(`${'a'.repeat(16)} b`), null);
  assert.equal(publicHttpsUrl('http://localhost:8080/x').ok, true);
  assert.equal(publicHttpsUrl('http://example.com').ok, false);
  assert.equal(publicHttpsUrl('https://u:p@example.com').ok, false);
  assert.equal(publicHttpsUrl('ftp://example.com').ok, false);
  assert.equal(publicHttpsUrl('https://example.com/a b').ok, false);
});
