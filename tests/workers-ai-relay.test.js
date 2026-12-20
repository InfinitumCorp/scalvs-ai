// api/_workers-ai.js relayWorkersAiStream: Workers AI SSE -> the app's event stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayWorkersAiStream } from '../api/_workers-ai.js';

const streamOf = (...chunks) => new ReadableStream({
  start(c) { for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch)); c.close(); },
});
async function events(res) {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((b) => JSON.parse(b.slice(5)));
}

test('a last delta without the closing blank line is relayed', async () => {
  const out = await events(relayWorkersAiStream(streamOf('data: {"response":"Hel"}\n\n', 'data: {"response":"lo"}'), 'm'));
  assert.deepEqual(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello');
  assert.equal(out.at(-1).type, 'done');
});

test('a CRLF blank line split across chunks ends the event', async () => {
  const out = await events(relayWorkersAiStream(streamOf('data: {"response":"a"}\r', '\n\r', '\ndata: {"response":"b"}\r\n\r\ndata: [DONE]\r\n\r\n'), 'm'));
  assert.equal(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'ab');
  assert.equal(out.at(-1).type, 'done');
});

test('a `data: null` event is skipped instead of failing the stream', async () => {
  const out = await events(relayWorkersAiStream(streamOf('data: null\n\n', 'data: {"response":"ok"}\n\n', 'data: [DONE]\n\n'), 'm'));
  assert.equal(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'ok');
  assert.equal(out.at(-1).type, 'done');
});

test('a delta whose content is not a string is skipped instead of failing the stream', async () => {
  const out = await events(relayWorkersAiStream(streamOf('data: {"choices":[{"delta":{"content":[{"type":"text","text":"x"}]}}]}\n\n', 'data: {"response":"ok"}\n\n', 'data: [DONE]\n\n'), 'm'));
  assert.equal(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'ok');
  assert.equal(out.at(-1).type, 'done');
});
