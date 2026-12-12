// api/_workers-ai.js relayWorkersAiStream: Workers AI SSE -> the app's event stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayWorkersAiStream, workersAiComplete, resultText } from '../api/_workers-ai.js';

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

test('content as a list of parts, or not text at all, never throws', async () => {
  assert.equal(resultText({ choices: [{ message: { content: [{ type: 'text', text: 'Hi' }, ' there'] } }] }), 'Hi there');
  assert.equal(resultText({ choices: [{ message: { content: { a: 1 } } }] }), '');
  assert.equal(resultText({ choices: [{ message: { content: null }, text: 'old' }] }), 'old');
  const complete = workersAiComplete({ AI: { run: async () => ({ choices: [{ message: { content: 42 } }] }) } }, 'm');
  await assert.rejects(complete('s', 'u'), /no text/);
  const out = await events(relayWorkersAiStream(streamOf(
    'data: {"choices":[{"delta":{"content":[{"type":"text","text":"Yo"}]}}]}\n\n',
    'data: {"choices":[{"delta":{"content":{"x":1}}}]}\n\ndata: [DONE]\n\n'), 'm'));
  assert.equal(out.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Yo');
  assert.equal(out.at(-1).type, 'done');
});
