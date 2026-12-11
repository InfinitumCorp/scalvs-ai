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

test('links render as before, and bracket-heavy lines render fast', () => {
  assert.match(md('see [1] [docs](https://example.com/a_b) now'), /\[1\] <a href="https:\/\/example\.com\/a_b"[^>]*>docs<\/a> now/);
  const t0 = performance.now();
  md('['.repeat(50000));
  md('[a](http://x'.repeat(8000));
  assert.ok(performance.now() - t0 < 1000, 'took too long');
});
