import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../api/run.js';

const originalFetch = globalThis.fetch;
const originalKey = process.env.ANTHROPIC_API_KEY;
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = originalKey;
});
const request = () => new Request('http://localhost/api/run', { method: 'POST', body: JSON.stringify({ task: 'Draft a memo' }) });

test('unconfigured runtime explicitly reports demo mode', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const response = await POST(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).mode, 'demo');
});

test('network failures become retryable JSON errors', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only';
  globalThis.fetch = async () => { throw new Error('private infrastructure detail'); };
  const response = await POST(request());
  assert.equal(response.status, 502);
  assert.equal(JSON.stringify(await response.json()).includes('private infrastructure'), false);
});

test('empty provider output is never a successful live run', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only';
  globalThis.fetch = async () => Response.json({ content: [] });
  assert.equal((await POST(request())).status, 502);
});

test('successful runtime output includes the provider result', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only';
  globalThis.fetch = async () => Response.json({ model: 'test-model', content: [{ type: 'text', text: 'Draft memo' }], usage: { input_tokens: 4, output_tokens: 2 } });
  const response = await POST(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.mode, 'live');
  assert.equal(body.output, 'Draft memo');
});

test('colliding tool names are made unique so the provider accepts them', async () => {
  const { uniqueToolNames } = await import('../api/run.js');
  const long = 'x'.repeat(64);
  const out = uniqueToolNames([{ name: 'a' }, { name: 'a' }, { name: long }, { name: long }, { name: 'a_2' }]);
  const names = out.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every((n) => n.length <= 64));
  assert.equal(names[0], 'a');
});

test('an agent with "Web search" gets the real web_search tool, not a simulated one', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const { buildSystemPrompt, agentSearches } = await import('../api/run.js');
  const agent = { name: 'Atlas', tools: ['Web search', 'METATRON¹⁰⁰'] };
  assert.equal(agentSearches(agent), true);
  assert.equal(agentSearches({ tools: ['GitHub'] }), false);
  const live = buildSystemPrompt(agent, [], [{ name: 'web_search', label: 'Web · search' }]);
  assert.doesNotMatch(live.split('Other tools')[1], /Web search/);
  assert.match(live, /METATRON/);
  assert.match(buildSystemPrompt(agent).split('Other tools')[1], /Web search/);

  let offered = null;
  const env = { AI: { async run(_model, input) { offered ??= (input.tools || []).map((t) => t.function?.name ?? t.name); return { response: 'Answer.' }; } } };
  const res = await POST(new Request('https://scalvs.test/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: 'Latest on X', agent }) }), env);
  assert.equal(res.status, 200);
  assert.ok(offered?.includes('web_search'), `tools offered: ${offered}`);

  offered = null;
  await POST(new Request('https://scalvs.test/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: 'Write', agent: { name: 'Quill', tools: [] } }) }), env);
  assert.ok(!offered?.includes('web_search'));
});

test('a previous output that is not text adds no empty "previous agent" section', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only';
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const post = (previous) => POST(new Request('http://localhost/api/run', { method: 'POST', body: JSON.stringify({ task: 'Draft a memo', previous }) }));
  await post({ not: 'text' });
  await post('   ');
  await post('Earlier draft');
  const texts = sent.map((b) => JSON.stringify(b.messages));
  assert.equal(texts.length, 3);
  assert.equal(texts[0].includes('previous agent'), false);
  assert.equal(texts[1].includes('previous agent'), false);
  assert.equal(texts[2].includes('previous agent'), true);
});
