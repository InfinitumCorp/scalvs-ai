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
