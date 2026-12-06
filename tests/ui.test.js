import test from 'node:test';
import assert from 'node:assert/strict';
import { esc, fmt, ago, md } from '../src/ui.js';

test('esc escapes HTML metacharacters and tolerates null', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(5), '5');
});

test('fmt formats numbers with grouping and fixed decimals', () => {
  assert.equal(fmt(1234567), '1,234,567');
  assert.equal(fmt(1.5, 2), '1.50');
  assert.equal(fmt(undefined), '0');
  assert.equal(fmt('abc'), '0');
});

test('ago buckets by seconds, minutes, hours, days', () => {
  const now = Date.now();
  assert.equal(ago(now - 5000), 'just now');
  assert.equal(ago(now - 5 * 60000), '5m ago');
  assert.equal(ago(now - 3 * 3600000), '3h ago');
  assert.equal(ago(now - 2 * 86400000), '2d ago');
});

test('md escapes raw HTML before formatting', () => {
  const out = md('<script>alert(1)</script>');
  assert.ok(!out.includes('<script>'));
  assert.equal(out, '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});

test('md renders headings, emphasis, and inline code', () => {
  assert.equal(md('# Title'), '<h3>Title</h3>');
  assert.equal(md('#### Deep'), '<h6>Deep</h6>');
  assert.equal(md('**b** and *i* and `c`'), '<p><strong>b</strong> and <em>i</em> and <code>c</code></p>');
});

test('md renders and closes unordered and ordered lists', () => {
  assert.equal(md('- a\n- b\n\ntext'), '<ul><li>a</li><li>b</li></ul><p>text</p>');
  assert.equal(md('1. a\n2) b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(md('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
});

test('md code fences keep content literal and handle unterminated fences', () => {
  assert.equal(md('```\n**x** <b>\n```'), '<pre><code>**x** &lt;b&gt;</code></pre>');
  assert.equal(md('```\nopen'), '<pre><code>open</code></pre>');
});

test('md links: only http(s), opened safely, markers inside URLs not formatted', () => {
  const out = md('[site](https://a.com/x_y_z*q*)');
  assert.equal(out, '<p><a href="https://a.com/x_y_z*q*" target="_blank" rel="noopener noreferrer">site</a></p>');
  assert.ok(!md('[x](javascript:alert(1))').includes('<a '));
  const bare = md('see https://a.com/path.');
  assert.ok(bare.includes('<a href="https://a.com/path" target="_blank" rel="noopener noreferrer">https://a.com/path</a>.'));
});

test('md link URLs cannot break out of the href attribute', () => {
  const out = md('[x](https://a.com/"onmouseover="alert(1))');
  assert.ok(!/href="[^"]*"\s*onmouseover/.test(out));
  assert.ok(!out.includes('"onmouseover'));
});
