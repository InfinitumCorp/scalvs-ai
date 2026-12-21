import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseProviders, validateEntry, resetRegistryWarnings } from '../api/_ai-registry.js';
import { aiFirstComplete, providerChat, orderedProviders, hasAiProviders, resetProviderState, AiUnavailable } from '../api/_ai-providers.js';
import { toAnthropicBody, fromAnthropicMessage } from '../api/_ai-anthropic.js';
import { resetGoogleAiState } from '../api/_google-ai.js';

const realFetch = globalThis.fetch; const env0 = { ...process.env }; const realWarn = console.warn;
const NL = String.fromCharCode(10);
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
const entry = (o = {}) => ({ name: 'mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', apiKeyEnv: 'MISTRAL_API_KEY', smart: ['big'], fast: ['small'], ...o });
let warnings;

beforeEach(() => {
  resetProviderState(); resetGoogleAiState(); resetRegistryWarnings(); warnings = [];
  console.warn = (m) => warnings.push(String(m));
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY; delete process.env.AI_PROVIDERS_FILE;
  process.env.MISTRAL_API_KEY = 'm-secret-value'; process.env.ANTH_KEY = 'a-secret-value';
});
afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; process.env = { ...env0 }; });

test('parse/validate: good entries normalise, bad ones are skipped with one warning each', () => {
  const list = parseProviders(JSON.stringify([entry(), { name: 'x', kind: 'nope' }, entry({ name: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKeyEnv: undefined, smart: 'auto' }), 'junk']));
  assert.deepEqual(list.map((p) => p.name), ['mistral', 'ollama']);
  assert.equal(list[0].priority, 20); assert.equal(list[1].smart, 'auto');
  assert.equal(warnings.length, 2);
  assert.deepEqual(parseProviders('not json'), []); assert.deepEqual(parseProviders(''), []);
  assert.throws(() => validateEntry(entry({ baseUrl: 'http://example.com/v1' })), /https/);
});

test('literal keys are rejected and never logged', () => {
  assert.throws(() => validateEntry(entry({ apiKey: 'sk-live-123' })), /literal key/);
  assert.throws(() => validateEntry(entry({ apiKeyEnv: 'sk-abcdef123456' })), /NAME/);
  assert.throws(() => validateEntry(entry({ headers: { Authorization: 'Bearer abc' } })), /reserved/);
  assert.throws(() => validateEntry(entry({ baseUrl: 'https://u:p@host/v1' })), /credentials/);
  parseProviders(JSON.stringify([entry({ apiKey: 'sk-live-123' })]));
  assert.ok(warnings.length === 1 && !warnings.join().includes('sk-live-123'));
});

test('priority ordering: Google at 10, custom by priority, ties keep config order', async () => {
  process.env.GEMINI_API_KEY = 'g';
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ name: 'late', priority: 30 }), entry({ name: 'early', priority: 5 }), entry({ name: 'mid' }), entry({ name: 'mid2' })]);
  assert.deepEqual((await orderedProviders()).map((p) => p.name), ['early', 'google', 'mid', 'mid2', 'late']);
  assert.equal(hasAiProviders(), true);
});

test('provider without its key is off; none configured = absent', async () => {
  delete process.env.MISTRAL_API_KEY;
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry()]);
  assert.equal(hasAiProviders(), false);
  await assert.rejects(providerChat({ body: { messages: [] } }), AiUnavailable);
});

test('openai adapter: bearer key in header only, model from smart/fast lists', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry()]);
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return json({ choices: [{ message: { content: 'hi' } }] }); };
  const a = await providerChat({ tier: 'fast', body: { messages: [{ role: 'user', content: 'x' }] } });
  assert.equal(a.model, 'small'); assert.equal(a.provider, 'mistral');
  assert.equal(calls[0].url, 'https://api.mistral.ai/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer m-secret-value');
  assert.ok(!calls[0].init.body.includes('m-secret-value'));
});

test('openai "auto" discovers models via GET /models', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ smart: 'auto' })]);
  const used = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/models')) return json({ data: [{ id: 'text-embedding-3' }, { id: 'chat-a' }] });
    used.push(JSON.parse(init.body).model); return json({ choices: [{ message: { content: 'ok' } }] });
  };
  await providerChat({ body: { messages: [] } });
  assert.deepEqual(used, ['chat-a']);
});

test('openai "auto": a null or malformed entry in /models does not discard the list', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ smart: 'auto' })]);
  const used = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/models')) return json({ data: [null, 'junk', { id: 'chat-a' }] });
    used.push(JSON.parse(init.body).model); return json({ choices: [{ message: { content: 'ok' } }] });
  };
  await providerChat({ body: { messages: [] } });
  assert.deepEqual(used, ['chat-a']);
});

test('anthropic adapter maps messages, tools and the reply', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ name: 'claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTH_KEY', smart: ['c1'] })]);
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init, body: JSON.parse(init.body) };
    return json({ model: 'c1', stop_reason: 'tool_use', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'f', input: { a: 1 } }], usage: { input_tokens: 3, output_tokens: 4 } });
  };
  const body = { max_tokens: 50, tools: [{ type: 'function', function: { name: 'f', description: 'd', parameters: { type: 'object' } } }],
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'u' }, { role: 'assistant', content: '', tool_calls: [{ id: 't0', function: { name: 'f', arguments: '{"z":2}' } }] }, { role: 'tool', tool_call_id: 't0', content: 'res' }] };
  const { res } = await providerChat({ body });
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], 'a-secret-value'); assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  assert.equal(seen.body.system, 'sys'); assert.equal(seen.body.tools[0].input_schema.type, 'object');
  assert.deepEqual(seen.body.messages[1].content[0], { type: 'tool_use', id: 't0', name: 'f', input: { z: 2 } });
  assert.equal(seen.body.messages[2].content[0].type, 'tool_result');
  const out = await res.json();
  assert.equal(out.choices[0].message.content, 'ok'); assert.equal(out.choices[0].message.tool_calls[0].function.arguments, '{"a":1}');
  assert.equal(toAnthropicBody({ messages: [] }, 'm').max_tokens, 2000); assert.ok(fromAnthropicMessage({}, 'm').choices);
  // stop_reason maps through own keys only; an inherited name falls back to 'stop'.
  assert.equal(fromAnthropicMessage({ stop_reason: 'max_tokens' }, 'm').choices[0].finish_reason, 'length');
  assert.equal(fromAnthropicMessage({ stop_reason: 'constructor' }, 'm').choices[0].finish_reason, 'stop');
});

test('fails over from a custom provider to the next one', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ name: 'first', priority: 1 }), entry({ name: 'second', priority: 2, baseUrl: 'https://second.example/v1' })]);
  const hosts = [];
  globalThis.fetch = async (url) => { hosts.push(new URL(String(url)).host); return String(url).includes('api.mistral.ai') ? new Response('boom', { status: 503 }) : json({ choices: [{ message: { content: 'ok' } }] }); };
  const r = await providerChat({ body: { messages: [] } });
  assert.equal(r.provider, 'second');
  hosts.length = 0; await providerChat({ body: { messages: [] } });
  assert.deepEqual(hosts, ['second.example']); // first is cooling
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ name: 'only' })]); resetProviderState();
  globalThis.fetch = async () => new Response('x', { status: 500 });
  await assert.rejects(providerChat({ body: { messages: [] } }), AiUnavailable);
});

test('AI_PROVIDERS_FILE that cannot be read (e.g. Workers, no filesystem) stops counting once it has been tried', async () => {
  delete process.env.AI_PROVIDERS_JSON;
  process.env.AI_PROVIDERS_FILE = './does-not-exist/providers.json';
  assert.equal(hasAiProviders(), true, 'not read yet: assume it may name a provider');
  assert.deepEqual(await orderedProviders(), []);
  assert.equal(hasAiProviders(), false, 'read and empty: no live model from it');
});

test('a custom provider\'s streamed answer may outlast the connect timeout', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry()]);
  globalThis.fetch = async (_url, init) => new Response(new ReadableStream({
    start(c) {
      const t = setTimeout(() => { c.enqueue(new TextEncoder().encode('data: [DONE]' + NL + NL)); c.close(); }, 120);
      init.signal.addEventListener('abort', () => { clearTimeout(t); c.error(init.signal.reason); });
    },
  }), { status: 200 });
  const { res } = await providerChat({ body: { stream: true, messages: [] }, timeoutMs: 30 });
  assert.match(await res.text(), /DONE/);
});

test('anthropic provider: a non-JSON 200 falls to the next model instead of throwing', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry({ name: 'claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTH_KEY', smart: ['c1', 'c2'] })]);
  const models = [];
  globalThis.fetch = async (url, init) => {
    const m = JSON.parse(init.body).model; models.push(m);
    if (m === 'c1') return new Response('<html>gateway</html>', { status: 200 });
    return json({ id: 'x', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  };
  const out = await providerChat({ body: { messages: [{ role: 'user', content: 'yo' }] } });
  assert.deepEqual(models, ['c1', 'c2']);
  assert.equal((await out.res.json()).choices[0].message.content, 'hi');
});

test('aiFirstComplete: array content yields its text parts, object content falls to the fallback (never "[object Object]")', async () => {
  process.env.AI_PROVIDERS_JSON = JSON.stringify([entry()]);
  globalThis.fetch = async () => json({ choices: [{ message: { content: [{ type: 'text', text: 'he' }, { type: 'text', text: 'llo' }] } }] });
  assert.equal(await aiFirstComplete(async () => 'fb')('s', 'u'), 'hello');
  globalThis.fetch = async () => json({ choices: [{ message: { content: { a: 1 } } }] });
  assert.equal(await aiFirstComplete(async () => 'fb')('s', 'u'), 'fb');
});
