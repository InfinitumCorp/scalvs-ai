import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicBody } from '../api/_ai-anthropic.js';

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

test('whitespace-only text and non-object tool arguments are not sent as the API would refuse them', () => {
  const out = toAnthropicBody({ messages: [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '\n ', tool_calls: [
      { id: 'a', function: { name: 'one', arguments: 'null' } },
      { id: 'b', function: { name: 'two', arguments: '[1,2]' } },
      { id: 'c', function: { name: 'three', arguments: '{"x":1}' } },
      { id: 'd', function: { name: 'four', arguments: 7 } },
    ] },
  ] }, 'm');
  const assistant = out.messages[1];
  assert.deepEqual(assistant.content.map((b) => b.type), ['tool_use', 'tool_use', 'tool_use', 'tool_use']);
  assert.deepEqual(assistant.content.map((b) => b.input), [{}, {}, { x: 1 }, {}]);
});
