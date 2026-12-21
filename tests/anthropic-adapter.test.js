import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicBody, fromAnthropicMessage, fromAnthropicStream } from '../api/_ai-anthropic.js';

test('the last tool round declares the tools in the history and forbids calling them', () => {
  const messages = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'calculator', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: '2' },
    { role: 'user', content: 'Now write the final answer.' },
  ];
  const out = toAnthropicBody({ messages }, 'm');
  assert.deepEqual(out.tools.map((t) => t.name), ['calculator']);
  assert.deepEqual(out.tool_choice, { type: 'none' });
});

test('a plain chat declares no tools', () => {
  const out = toAnthropicBody({ messages: [{ role: 'user', content: 'q' }] }, 'm');
  assert.equal(out.tools, undefined);
  assert.equal(out.tool_choice, undefined);
});

test('null or non-object content blocks in a reply are skipped, not a TypeError', () => {
  const out = fromAnthropicMessage({ content: [null, 'x', { type: 'text', text: 'hi' }, 7], stop_reason: 'end_turn' }, 'm');
  assert.equal(out.choices[0].message.content, 'hi');
});

test('tool-call arguments that are not a JSON object are sent as an empty input object', () => {
  for (const args of ['null', '5', '[1]', '"x"', '{bad', '', undefined, null, [1]]) {
    const messages = [{ role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 't', arguments: args } }] }];
    const block = toAnthropicBody({ messages }, 'm').messages[0].content[0];
    assert.deepEqual(block.input, {}, `arguments ${JSON.stringify(args)}`);
  }
  const ok = toAnthropicBody({ messages: [{ role: 'assistant', tool_calls: [{ id: '1', function: { name: 't', arguments: '{"a":1}' } }] }] }, 'm');
  assert.deepEqual(ok.messages[0].content[0].input, { a: 1 });
});

test('fromAnthropicStream: a `data: null` event is skipped instead of erroring the stream', async () => {
  const body = new Response('data: null\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\ndata: {"type":"message_stop"}\n\n').body;
  const out = await new Response(fromAnthropicStream({ body }, 'm').body).text();
  assert.match(out, /"content":"hi"/);
  assert.match(out, /\[DONE\]/);
});

test('a text block whose text is not a string is dropped instead of becoming "[object Object]"', () => {
  const out = fromAnthropicMessage({ content: [{ type: 'text', text: { a: 1 } }, { type: 'text', text: ['x'] }, { type: 'text', text: 'ok' }] }, 'm');
  assert.equal(out.choices[0].message.content, 'ok');
});

test('array-of-parts content keeps its text and object content is empty, never "[object Object]"', () => {
  const out = toAnthropicBody({ messages: [
    { role: 'system', content: [{ type: 'text', text: 'sys' }] },
    { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url' }, 'b'] },
    { role: 'assistant', content: { x: 1 } },
    { role: 'user', content: 'q' },
    { role: 'tool', tool_call_id: '1', content: 7 },
  ] }, 'm');
  assert.equal(out.system, 'sys');
  assert.equal(JSON.stringify(out).includes('[object Object]'), false);
  assert.equal(out.messages[0].content[0].text, 'a\nb');
  assert.equal(out.messages[0].content[1].content, undefined);
  assert.equal(out.messages[0].content.at(-1).content, '7');
});
