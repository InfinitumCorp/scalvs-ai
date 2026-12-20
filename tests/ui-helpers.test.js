// esc, fmt and ago: the small rendering helpers used across the views.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { esc, fmt, ago } = await import('../src/ui.js');

test('esc escapes markup characters and tolerates null/undefined/numbers', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
});

test('esc does not double-escape in one pass but is not idempotent by design', () => {
  assert.equal(esc('&amp;'), '&amp;amp;');
});

test('fmt groups thousands, pads decimals and treats junk as zero', () => {
  assert.equal(fmt(1234567), '1,234,567');
  assert.equal(fmt(1.5, 2), '1.50');
  assert.equal(fmt(1.005, 0), '1');
  assert.equal(fmt(undefined), '0');
  assert.equal(fmt('abc', 2), '0.00');
});

test('ago buckets into just now, minutes, hours and days', () => {
  const now = Date.now();
  const realNow = Date.now;
  Date.now = () => now;
  try {
    assert.equal(ago(now - 59_000), 'just now');
    assert.equal(ago(now - 60_000), '1m ago');
    assert.equal(ago(now - 3_599_000), '59m ago');
    assert.equal(ago(now - 3_600_000), '1h ago');
    assert.equal(ago(now - 86_400_000), '1d ago');
    assert.equal(ago(now - 3 * 86_400_000), '3d ago');
    assert.equal(ago(now + 5_000), 'just now');
  } finally { Date.now = realNow; }
});
