// Tool loops: provider fallback, the last Claude round, and Stop.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runToolLoop } from '../api/run.js';
import { googleChat, GoogleUnavailable, resetGoogleAiState } from '../api/_google-ai.js';
import { EndpointPool } from '../api/_resilience.js';

const realFetch = globalThis.fetch;
const env0 = { ...process.env };
afterEach(() => { globalThis.fetch = realFetch; process.env = { ...env0 }; resetGoogleAiState(); });

const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const toolCall = { choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'act', arguments: '{}' } }] } }] };
const tool = (extra, ran) => ({ name: 'act', label: 'App · act', description: 'd', inputSchema: { type: 'object' }, run: async () => { ran.count++; return 'done'; }, ...extra });

// Gemini asks for the tool once, then runs out of quota; Claude is the next provider.
function geminiThenClaude() {
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_SMART_MODEL = 'gemini-2.5-flash';
  let google = 0;
  let claude = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/models?')) return new Response('', { status: 500 });
    if (String(url).includes('anthropic')) {
      claude++;
      return ok(claude === 1
        ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'act', input: {} }] }
        : { model: 'claude', stop_reason: 'end_turn', content: [{ type: 'text', text: 'from claude' }] });
    }
    return ++google === 1 ? ok(toolCall) : new Response('', { status: 429 });
  };
}

test('a provider failing after a write tool ran does not start the task over', async () => {
  geminiThenClaude();
  const ran = { count: 0 };
  await assert.rejects(runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [tool({}, ran)] }), GoogleUnavailable);
  assert.equal(ran.count, 1);
});

test('after only read-only tools, the next provider still takes over', async () => {
  geminiThenClaude();
  const ran = { count: 0 };
  const result = await runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [tool({ readOnly: true }, ran)] });
  assert.equal(result.output, 'from claude');
});

test('the last Claude tool round still declares the tools and forbids calling them', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return ok(body.tool_choice
      ? { model: 'claude', stop_reason: 'end_turn', content: [{ type: 'text', text: 'final' }] }
      : { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${bodies.length}`, name: 'act', input: {} }] });
  };
  const result = await runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [tool({}, { count: 0 })] });
  assert.equal(result.output, 'final');
  assert.ok(bodies.every((b) => b.tools.length === 1));
  assert.deepEqual(bodies.at(-1).tool_choice, { type: 'none' });
});

test('Stop ends a Workers AI tool loop between rounds', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  const stop = new AbortController();
  let calls = 0;
  const env = { AI: { run: async () => { calls++; stop.abort(); return { tool_calls: [{ name: 'act', arguments: { n: calls } }] }; } } };
  await assert.rejects(runToolLoop({ env, key: '', system: 's', user: 'u', tools: [tool({}, { count: 0 })], signal: stop.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('one visitor pressing Stop does not bench the Google model for the next one', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const stop = new AbortController();
  const args = { body: { messages: [] }, models: ['gemini-2.5-flash'] };
  globalThis.fetch = async () => { stop.abort(); throw new DOMException('aborted', 'AbortError'); };
  await assert.rejects(googleChat({ ...args, signal: stop.signal }), GoogleUnavailable);
  globalThis.fetch = async () => ok({ choices: [] });
  assert.equal((await googleChat(args)).model, 'gemini-2.5-flash');
});

test('a hung model server trips its breaker, so the next server gets a turn', async () => {
  const pool = new EndpointPool(['http://hung.test', 'http://good.test'], { retries: 0, breaker: { failures: 2 } });
  const fetchImpl = (url, init) => {
    if (url.startsWith('http://good.test')) return Promise.resolve(ok({}));
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  };
  const call = () => pool.fetch('/x', { signal: AbortSignal.timeout(20) }, { fetchImpl });
  const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout alone doesn't hold the process open
  try {
    await assert.rejects(call(), { name: 'TimeoutError' });
    await assert.rejects(call(), { name: 'TimeoutError' });
    assert.equal((await call()).status, 200);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('generate: a non-JSON Claude reply is a readable error, not a SyntaxError', async () => {
  const { generate } = await import('../api/run.js');
  delete process.env.GEMINI_API_KEY;
  for (const body of ['<html>bad gateway</html>', 'null']) {
    globalThis.fetch = async () => new Response(body, { status: 200 });
    await assert.rejects(generate({ env: {}, key: 'k', system: 's', user: 'u' }), /not valid JSON/);
  }
});

test('the Claude tool loop: a non-JSON reply is a readable error, not a SyntaxError', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  for (const body of ['<html>bad gateway</html>', 'null']) {
    globalThis.fetch = async () => new Response(body, { status: 200 });
    await assert.rejects(runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [tool({}, { count: 0 })] }), /not valid JSON/);
  }
});

test('a null tool call entry or non-array tool_calls in a Workers AI reply is ignored, not thrown on', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  for (const tool_calls of [[null, 'x'], 'oops', { name: 'act' }]) {
    const env = { AI: { run: async () => ({ tool_calls, response: 'plain answer' }) } };
    const result = await runToolLoop({ env, key: '', system: 's', user: 'u', tools: [tool({}, { count: 0 })] });
    assert.equal(result.output, 'plain answer');
  }
});

test('tool-call arguments that parse to null, a number or an array reach the tool as an empty object', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_SMART_MODEL = 'gemini-2.5-flash';
  for (const args of ['null', '5', '[1]']) {
    let n = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/models?')) return new Response('', { status: 500 });
      return ++n === 1
        ? ok({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'act', arguments: args } }] } }] })
        : ok({ choices: [{ message: { content: 'finished' } }] });
    };
    const seen = [];
    const t = tool({ run: async (a) => { seen.push(a); return 'done'; } }, { count: 0 });
    const result = await runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [t] });
    assert.equal(result.output, 'finished');
    assert.deepEqual(seen, [{}]);
  }
});

test('Workers AI tool-call arguments that are null or an array reach the tool as an empty object', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  const seen = [];
  let round = 0;
  const env = { AI: { run: async () => (++round === 1
    ? { tool_calls: [{ name: 'act', arguments: 'null' }, { name: 'act', arguments: [1] }] }
    : { response: 'ok' }) } };
  const t = { ...tool({}, { count: 0 }), run: async (input) => { seen.push(input); return 'done'; } };
  await runToolLoop({ env, key: '', system: 's', user: 'u', tools: [t] });
  assert.deepEqual(seen, [{}]); // both normalise to {}, so the second is deduped
});

test('a tool-loop final answer whose content is an array of parts yields its text, never "[object Object]"', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_SMART_MODEL = 'gemini-2.5-flash';
  for (const [content, expected] of [[[{ type: 'text', text: 'fin' }, { text: 'ished' }], 'finished'], [{ x: 1 }, '']]) {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/models?')) return new Response('', { status: 500 });
      return ok({ choices: [{ message: { content } }] });
    };
    const result = await runToolLoop({ env: {}, key: 'k', system: 's', user: 'u', tools: [tool({}, { count: 0 })] });
    assert.equal(result.output, expected);
  }
});
