import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicBody, fromAnthropicMessage } from '../api/_ai-anthropic.js';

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
