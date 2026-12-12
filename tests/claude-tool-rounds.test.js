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

test('Google tool loop: a null entry in tool_calls is not echoed back to the model', async () => {
  const { resetGoogleAiState } = await import('../api/_google-ai.js');
  resetGoogleAiState();
  const realFetch = globalThis.fetch;
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/models?')) return Response.json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] });
    const body = JSON.parse(init.body);
    bodies.push(body);
    return Response.json(bodies.length === 1
      ? { choices: [{ message: { content: '', tool_calls: [null, { id: 'c1', type: 'function', function: { name: 'calc', arguments: '{}' } }] } }] }
      : { choices: [{ message: { content: 'done' } }] });
  };
  try {
    const tools = [{ name: 'calc', label: 'Calc · calc', description: 'd', inputSchema: { type: 'object', properties: {} }, run: async () => '42' }];
    const out = await runToolLoop({ env: {}, key: undefined, system: 's', user: 'u', tools });
    assert.equal(out.output, 'done');
    const assistant = bodies[1].messages.find((m) => m.role === 'assistant');
    assert.deepEqual(assistant.tool_calls.map((c) => c.id), ['c1']);
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved;
    resetGoogleAiState();
  }
});

test('Claude tool loop: null content blocks are skipped and a tool result that is not text is sent as text', async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const content = bodies.length === 1
      ? [null, { type: 'tool_use', id: 't1', name: 'calc', input: {} }]
      : [null, { type: 'text', text: 'answer' }, { type: 'text', text: { x: 1 } }];
    return Response.json({ model: 'm', stop_reason: bodies.length === 1 ? 'tool_use' : 'end_turn', content });
  };
  try {
    const tools = [{ name: 'calc', label: 'Calc · calc', description: 'd', inputSchema: { type: 'object', properties: {} }, run: async () => ({ value: 42 }) }];
    const out = await runToolLoop({ env: {}, key: 'test-key', system: 's', user: 'u', tools });
    assert.equal(out.output, 'answer');
    assert.deepEqual(bodies[1].messages[1].content, [{ type: 'tool_use', id: 't1', name: 'calc', input: {} }]);
    assert.equal(bodies[1].messages[2].content[0].content, '{"value":42}');
  } finally {
    globalThis.fetch = realFetch;
  }
});
