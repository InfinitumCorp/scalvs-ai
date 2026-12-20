// api/search.js readEvents: the server-side reader of the model stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEvents } from '../api/search.js';

const streamOf = (...chunks) => new Response(new ReadableStream({
  start(c) { for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch)); c.close(); },
}));

test('readEvents delivers a last event that has no closing blank line', async () => {
  const got = [];
  await readEvents(streamOf('data: {"type":"text","text":"hi"}\n\n', 'data: {"type":"done","model":"m"}'), (e) => got.push(e));
  assert.deepEqual(got.map((e) => e.type), ['text', 'done']);
});

test('readEvents accepts CRLF, also when split across chunks', async () => {
  const got = [];
  await readEvents(streamOf('data: {"type":"text","text":"a"}\r', '\n\r\ndata: {"type":"text","text":"b"}\r\n\r\n'), (e) => got.push(e.text));
  assert.deepEqual(got, ['a', 'b']);
});

test('readEvents never hands a null or non-object event to the callback', async () => {
  const got = [];
  await readEvents(streamOf('data: null\n\ndata: 7\n\ndata: "x"\n\ndata: {"type":"text","text":"ok"}\n\n'), (e) => got.push(e));
  assert.deepEqual(got, [{ type: 'text', text: 'ok' }]);
});
