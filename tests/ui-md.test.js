// md() renders model and shared-chat text: it must never let markup or script through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { md, esc } from '../src/ui.js';

test('raw HTML and attribute breakouts stay text', () => {
  const out = md('<img src=x onerror=alert(1)> **<script>alert(1)</script>**');
  assert.ok(!/<img|<script/i.test(out), out);
  const link = md('[click](https://example.com/"onmouseover="alert(1))');
  assert.ok(!/href="[^"]*"onmouseover/.test(link), link);
  assert.ok(!/\sonmouseover=/.test(link.replace(/&quot;/g, '')) || !/"\s*onmouseover/.test(link), link);
});

test('only http(s) links become anchors', () => {
  assert.ok(!md('[x](javascript:alert(1))').includes('<a '));
  assert.ok(!md('[x](data:text/html,hi)').includes('<a '));
  assert.match(md('see https://scalvs.app/x_y_z.'), /<a href="https:\/\/scalvs\.app\/x_y_z" target="_blank" rel="noopener noreferrer">/);
});

test('code blocks keep their content escaped', () => {
  assert.equal(md('```\n<b>hi</b>\n```'), '<pre><code>&lt;b&gt;hi&lt;/b&gt;</code></pre>');
  assert.equal(esc(`"'<>&`), '&quot;&#39;&lt;&gt;&amp;');
});

const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test('links keep the parentheses that belong to the address', () => {
  const wiki = 'https://en.wikipedia.org/wiki/Mercury_(planet)';
  assert.deepEqual(hrefs(md(`1. [Mercury](${wiki})`)), [wiki]);
  assert.deepEqual(hrefs(md(`see ${wiki}.`)), [wiki]);
  assert.deepEqual(hrefs(md(`(see ${wiki})`)), [wiki]);
  assert.deepEqual(hrefs(md('[x](https://a.com/f(g(h))_i) end')), ['https://a.com/f(g(h))_i']);
  // Parentheses around a link are not part of it.
  assert.deepEqual(hrefs(md('(see https://a.com/x), then ([y](https://a.com/y))')), ['https://a.com/x', 'https://a.com/y']);
});

test('many unmatched parentheses do not stall the renderer', () => {
  const started = Date.now();
  md(`https://a.com/${'('.repeat(20000)} [x](https://a.com/${'a('.repeat(20000)}`);
  md(' (https://a.com/(('.repeat(3000));
  assert.ok(Date.now() - started < 2000);
});

test('a NUL byte in the text cannot stand in for a link', () => {
  assert.equal(md('a\u00000\u0000b'), '<p>a0b</p>');
});
