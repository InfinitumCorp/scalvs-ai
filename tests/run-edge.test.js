import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { POST, GET, buildSystemPrompt, runToolLoop, PERSONALITIES } from '../api/run.js';

const originalFetch = globalThis.fetch;
const KEYS = ['ANTHROPIC_API_KEY', 'OPENCLAW_URL', 'OPEN_WEIGHTS_URL', 'OPEN_WEIGHTS_MODEL'];
const saved = {};
beforeEach(() => { for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const post = (body, env) => POST(new Request('http://localhost/api/run', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env);

test('buildSystemPrompt clips fields, lists tools and memory, and names live apps once', () => {
  const p = buildSystemPrompt({ name: 'N'.repeat(200), role: 'R', tools: ['a', 'b'], instructions: 'Be kind' }, ['mem1'], [{ label: 'Gmail · search' }, { label: 'Gmail · read' }]);
  assert.ok(p.includes(`"${'N'.repeat(80)}"`));
  assert.ok(!p.includes('N'.repeat(81)));
  assert.ok(p.includes('- a\n- b'));
  assert.ok(p.includes('- mem1'));
  assert.ok(p.includes('Operator instructions:\nBe kind'));
  assert.ok(p.includes('Connected apps you can use right now through function calls: Gmail.'));
});

test('buildSystemPrompt falls back to defaults', () => {
  const p = buildSystemPrompt();
  assert.ok(p.includes('"Agent"'));
  assert.ok(p.includes('General assistant'));
  assert.ok(p.includes('- none'));
  assert.ok(p.includes('(no shared context)'));
  assert.ok(!p.includes('Connected apps'));
});

test('GET reports live only when a provider is configured', async () => {
  assert.equal((await GET(null, {})).status, 200);
  assert.equal((await (await GET(null, {})).json()).live, false);
  assert.equal((await (await GET(null, { AI: { run() {} } })).json()).live, true);
  process.env.OPENCLAW_URL = 'http://claw.test';
  assert.equal((await (await GET(null, {})).json()).engine, 'openclaw');
});

test('POST rejects invalid JSON and missing tasks', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post({ task: '   ' })).status, 400);
  assert.equal((await post({})).status, 400);
});

test('POST sends history, files, personality and clips the task', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return Response.json({ model: 'm', content: [{ type: 'text', text: 'ok' }] }); };
  const res = await post({
    task: 'x'.repeat(7000), personality: 'concise',
    history: Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `turn${i}` })),
    files: [{ name: 'a.txt', text: 'FILEBODY' }],
    previous: 'PREV',
  });
  assert.equal(res.status, 200);
  const user = sent.messages[0].content;
  assert.ok(!user.includes('turn2'), 'only last 12 history turns');
  assert.ok(user.includes('turn3') && user.includes('Assistant: turn3'));
  assert.ok(user.includes('Attached file: a.txt') && user.includes('FILEBODY'));
  assert.ok(user.includes('PREV'));
  assert.ok(!user.includes('x'.repeat(6001)));
  assert.ok(sent.system.includes(PERSONALITIES.concise));
});

test('runToolLoop (Claude) runs a tool, reports used labels and flags errors', async () => {
  const calls = [];
  const tools = [
    { name: 'echo', label: 'App · echo', description: 'd', inputSchema: {}, run: async (i) => { calls.push(i); return 'echoed'; } },
    { name: 'boom', label: 'App · boom', description: 'd', inputSchema: {}, run: async () => { throw new Error('bad thing'); } },
  ];
  const bodies = [];
  let n = 0;
  globalThis.fetch = async (_u, init) => {
    bodies.push(JSON.parse(init.body));
    if (n++ === 0) return Response.json({ stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 't1', name: 'echo', input: { q: 1 } },
      { type: 'tool_use', id: 't2', name: 'boom', input: null },
      { type: 'tool_use', id: 't3', name: 'ghost', input: {} },
    ] });
    return Response.json({ model: 'mm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'final' }] });
  };
  const out = await runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools });
  assert.equal(out.output, 'final');
  assert.equal(out.model, 'mm');
  assert.deepEqual(out.used, ['App · echo', 'App · boom']);
  assert.deepEqual(calls, [{ q: 1 }]);
  const results = bodies[1].messages.at(-1).content;
  assert.equal(results[0].is_error, undefined);
  assert.match(results[1].content, /^Error: bad thing/);
  assert.equal(results[1].is_error, true);
  assert.equal(results[2].content, 'Unknown tool ghost');
});

test('runToolLoop (Claude) stops after max rounds and surfaces HTTP errors', async () => {
  const tools = [{ name: 't', label: 'A · t', description: '', inputSchema: {}, run: async () => 'x' }];
  let n = 0, lastBody;
  globalThis.fetch = async (_u, init) => { n++; lastBody = JSON.parse(init.body); return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'i', name: 't', input: {} }] }); };
  await assert.rejects(runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools }), /Too many tool rounds/);
  assert.equal(n, 9);
  assert.equal(lastBody.tools, undefined, 'final round offers no tools');
  globalThis.fetch = async () => new Response('no', { status: 500 });
  await assert.rejects(runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools }), /500/);
});

test('runToolLoop (Workers AI) dedupes repeated calls and then forces a final answer', async () => {
  let runs = 0;
  const tools = [{ name: 't', label: 'A · t', description: '', inputSchema: {}, run: async () => { runs++; return 'result'; } }];
  const seen = [];
  const env = { AI: { run: async (_m, req) => {
    seen.push(req);
    if (req.tools) return { tool_calls: [{ name: 't', arguments: '{"a":1}' }] };
    return { response: ' done ' };
  } } };
  const out = await runToolLoop({ env, system: 's', user: 'u', tools });
  assert.equal(runs, 1);
  assert.equal(out.output, 'done');
  assert.deepEqual(out.used, ['A · t']);
  assert.ok(seen.at(-1).messages.some((m) => /final answer/.test(m.content)));
  assert.ok(seen.some((r) => r.messages.some((m) => m.role === 'tool' && /already called/.test(m.content))));
});

test('runToolLoop (open weights) parses string tool arguments and returns the answer', async () => {
  process.env.OPEN_WEIGHTS_URL = 'http://ow.test/v1';
  let n = 0, got;
  const tools = [{ name: 't', label: 'A · t', description: '', inputSchema: {}, run: async (i) => { got = i; return 'r'; } }];
  globalThis.fetch = async () => {
    if (n++ === 0) return Response.json({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', function: { name: 't', arguments: '{"x":2}' } }] } }] });
    return Response.json({ choices: [{ message: { content: '<think>hm</think>Answer' } }] });
  };
  const out = await runToolLoop({ env: {}, system: 's', user: 'u', tools });
  assert.deepEqual(got, { x: 2 });
  assert.equal(out.output, 'Answer');
});
