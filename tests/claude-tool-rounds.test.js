// The Claude tool loop's last round: tools stay defined (the history refers to them) and
// tool_choice "none" makes the model answer instead of calling again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runToolLoop } from '../api/run.js';

test('Claude tool loop: the final round keeps tools and forbids new calls', async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const content = body.tool_choice?.type === 'none'
      ? [{ type: 'text', text: 'final answer' }]
      : [{ type: 'tool_use', id: `t${bodies.length}`, name: 'calc', input: { n: bodies.length } }];
    return new Response(JSON.stringify({ model: 'm', stop_reason: body.tool_choice ? 'end_turn' : 'tool_use', content }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const tools = [{ name: 'calc', label: 'Calc · calc', description: 'd', inputSchema: { type: 'object', properties: {} }, run: async () => 'ok' }];
    const out = await runToolLoop({ env: {}, key: 'test-key', system: 's', user: 'u', tools });
    assert.equal(out.output, 'final answer');
    assert.ok(bodies.every((b) => Array.isArray(b.tools) && b.tools.length === 1));
    assert.deepEqual(bodies.at(-1).tool_choice, { type: 'none' });
    assert.ok(bodies.slice(0, -1).every((b) => b.tool_choice === undefined));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Workers AI tool loop: tool_calls that is not a list reads as no calls', async () => {
  const env = { AI: { run: async () => ({ response: 'plain answer', tool_calls: { name: 'calc' } }) } };
  const tools = [{ name: 'calc', label: 'Calc · calc', description: 'd', inputSchema: { type: 'object', properties: {} }, run: async () => 'ok' }];
  const out = await runToolLoop({ env, key: undefined, system: 's', user: 'u', tools });
  assert.equal(out.output, 'plain answer');
  assert.deepEqual(out.used, []);
});
