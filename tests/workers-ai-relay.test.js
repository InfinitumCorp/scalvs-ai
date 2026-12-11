// api/_workers-ai.js relayWorkersAiStream: Workers AI SSE -> the app's event stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayWorkersAiStream, resultText } from '../api/_workers-ai.js';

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

test('a whole answer handed back for a stream request is relayed as one text event, not a broken stream', async () => {
  const out = await events(relayWorkersAiStream({ response: 'Whole answer', usage: { total_tokens: 3 } }, 'm'));
  assert.deepEqual(out, [{ type: 'text', text: 'Whole answer' }, { type: 'done', model: 'm', usage: { total_tokens: 3 } }]);
  const res = await events(relayWorkersAiStream(new Response('data: {"response":"via body"}\n\ndata: [DONE]\n\n'), 'm'));
  assert.equal(res.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'via body');
  for (const odd of [null, undefined, 1, {}, { response: '  ' }, { choices: [{ message: { content: ['a'] } }] }]) {
    const ev = await events(relayWorkersAiStream(odd, 'm'));
    assert.equal(ev.length, 1);
    assert.equal(ev[0].type, 'error');
  }
});

test('resultText is always a string', () => {
  for (const odd of [null, 1, {}, { choices: 'x' }, { choices: [{ message: { content: ['a'] } }] }, { choices: [{ text: 5 }] }]) assert.equal(resultText(odd), '');
  assert.equal(resultText({ choices: [{ message: { content: 'hi' } }] }), 'hi');
});
