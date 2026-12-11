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

test('md: long lines of "[" or unclosed links render in linear time, and links render as before', () => {
  for (const unit of ['[', '![', '**[', '[x](http://a', '[x](https://a.b/']) {
    const line = unit.repeat(Math.ceil(40000 / unit.length));
    const t0 = performance.now();
    md(line);
    assert.ok(performance.now() - t0 < 250, `${JSON.stringify(unit)} x ${line.length} chars took too long`);
  }
  assert.equal(md('See [Docs](https://a.b/c?d=1) now'), '<p>See <a href="https://a.b/c?d=1" target="_blank" rel="noopener noreferrer">Docs</a> now</p>');
  assert.equal(md('[a](javascript:alert(1))'), '<p>[a](javascript:alert(1))</p>');
});
