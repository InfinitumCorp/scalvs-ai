// readStream (src/runner.js): the client side of /api/run streaming, across awkward chunking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStream } from '../src/runner.js';

const res = (chunks) => ({ body: new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }) });
const ev = (o) => `data: ${JSON.stringify(o)}`;

test('a done event without its trailing blank line still finishes the run', async () => {
  assert.equal(await readStream(res([`${ev({ type: 'text', text: 'Hi' })}\n\n${ev({ type: 'done' })}`])), 'Hi');
});

test('CRLF framing split across chunks does not merge or lose events', async () => {
  const all = `${ev({ type: 'text', text: 'A' })}\r\n\r\n${ev({ type: 'text', text: 'B' })}\r\n\r\n${ev({ type: 'done' })}\r\n\r\n`;
  for (let i = 1; i < all.length; i++) {
    assert.equal(await readStream(res([all.slice(0, i), all.slice(i)])), 'AB', `split at ${i}`);
  }
});

test('a multi-byte character split across chunks is kept', async () => {
  const bytes = new TextEncoder().encode(`${ev({ type: 'text', text: 'Привет' })}\n\n${ev({ type: 'done' })}\n\n`);
  const body = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 20)); c.enqueue(bytes.slice(20)); c.close(); } });
  assert.equal(await readStream({ body }), 'Привет');
});

test('error events and streams with no done fail', async () => {
  await assert.rejects(readStream(res([`${ev({ type: 'error', error: 'boom' })}\n\n`])), /boom/);
  await assert.rejects(readStream(res([`${ev({ type: 'text', text: 'x' })}\n\n`])), /ended early/);
});
