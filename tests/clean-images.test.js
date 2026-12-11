// api/grok.js cleanImages: image attachments sent to the vision models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanImages } from '../api/grok.js';

test('line-wrapped base64 is joined, so the Claude path can split the data URL', () => {
  const [d] = cleanImages(['data:image/png;base64,iVBORw0K\r\nGgoAAAAN\nSUhEUg==']);
  assert.equal(d, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');
  assert.ok(/^data:([^;]+);base64,(.*)$/.test(d));
});

test('non-images, non-base64 and oversized items are dropped; at most four are kept', () => {
  assert.deepEqual(cleanImages(['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,<script>', 'data:image/png;base64,', 'https://x/y.png', 5, null]), []);
  assert.deepEqual(cleanImages('x'), []);
  assert.equal(cleanImages(['data:image/png;base64,' + 'A'.repeat(2_800_000)]).length, 0);
  assert.equal(cleanImages(Array(6).fill('data:image/jpeg;base64,AAAA')).length, 4);
});
