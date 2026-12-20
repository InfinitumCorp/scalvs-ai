import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GEMINI_MODEL, hasGemini, geminiModel, geminiEndpoint, geminiRequestBody,
  geminiText, geminiUsage, relayGeminiStream,
} from '../api/_gemini.js';

const env0 = { ...process.env };
afterEach(() => { process.env = { ...env0 }; });

const enc = new TextEncoder();
function upstreamOf(chunks, { failAfter = false } = {}) {
  let i = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (i < chunks.length) { controller.enqueue(enc.encode(chunks[i++])); return; }
      if (failAfter) controller.error(new Error('socket reset'));
      else controller.close();
    },
    cancel() { cancelled = true; },
  });
  return { response: new Response(body), wasCancelled: () => cancelled };
}
async function events(res) {
  const raw = await res.text();
  return raw.split('\n\n').filter(Boolean).map((block) => JSON.parse(block.replace(/^data: /, '')));
}
const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const chunk = (text, extra = {}) => ({ candidates: [{ content: { parts: [{ text }] } }], ...extra });

test('hasGemini follows GEMINI_API_KEY', () => {
  delete process.env.GEMINI_API_KEY;
  assert.equal(hasGemini(), false);
  process.env.GEMINI_API_KEY = 'k';
  assert.equal(hasGemini(), true);
});

test('geminiModel: default, models/ prefix stripped, unsafe names refused', () => {
  delete process.env.GEMINI_MODEL;
  assert.equal(geminiModel(), DEFAULT_GEMINI_MODEL);
  process.env.GEMINI_MODEL = ' models/gemini-2.0-flash ';
  assert.equal(geminiModel(), 'gemini-2.0-flash');
  for (const bad of ['../../v1/files', 'a b', 'x?key=1', 'm/'.repeat(5), 'a'.repeat(81)]) {
    process.env.GEMINI_MODEL = bad;
    assert.equal(geminiModel(), DEFAULT_GEMINI_MODEL, bad);
  }
});

test('geminiEndpoint: AI Studio by default, stream uses SSE', () => {
  delete process.env.GEMINI_BASE_URL; delete process.env.GEMINI_MODEL;
  assert.equal(geminiEndpoint(false), `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`);
  assert.equal(geminiEndpoint(true), `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:streamGenerateContent?alt=sse`);
});

test('geminiEndpoint: custom HTTPS gateway keeps only its origin', () => {
  process.env.GEMINI_BASE_URL = 'https://gw.example.com/some/path';
  process.env.GEMINI_MODEL = 'gemini-2.5-pro';
  assert.equal(geminiEndpoint(false), 'https://gw.example.com/v1beta/models/gemini-2.5-pro:generateContent');
});

test('geminiEndpoint refuses Vertex, plain HTTP, credentials, query and junk', () => {
  for (const base of [
    'https://us-central1-aiplatform.googleapis.com',
    'https://aiplatform.googleapis.com',
    'https://my-vertex-proxy.example.com',
    'http://generativelanguage.googleapis.com',
    'https://user:pw@gw.example.com',
    'https://gw.example.com/?key=1',
    'https://gw.example.com/#x',
    'not a url',
    'file:///etc/passwd',
  ]) {
    process.env.GEMINI_BASE_URL = base;
    assert.equal(geminiEndpoint(false), null, base);
    assert.equal(geminiEndpoint(true), null, base);
  }
});

test('geminiRequestBody: thinking off only for 2.5 / 3 models', () => {
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';
  const body = geminiRequestBody('sys', 'hello');
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'sys' }] });
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'hello' }] }]);
  assert.equal(body.generationConfig.maxOutputTokens, 1500);
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  process.env.GEMINI_MODEL = 'gemini-3-pro-preview';
  assert.ok(geminiRequestBody('s', 'u').generationConfig.thinkingConfig);
  process.env.GEMINI_MODEL = 'gemini-2.0-flash';
  assert.equal(geminiRequestBody('s', 'u').generationConfig.thinkingConfig, undefined);
});

test('geminiText joins text parts and drops thoughts and junk', () => {
  assert.equal(geminiText(null), '');
  assert.equal(geminiText({}), '');
  assert.equal(geminiText({ candidates: [{ content: { parts: 'x' } }] }), '');
  assert.equal(geminiText({ candidates: [{ content: { parts: [
    { text: 'secret plan', thought: true }, { text: 'Hel' }, null, { inlineData: {} }, { text: 5 }, { text: 'lo' },
  ] } }] }), 'Hello');
});

test('geminiUsage maps token counts and tolerates missing fields', () => {
  assert.equal(geminiUsage({}), null);
  assert.equal(geminiUsage({ usageMetadata: 'x' }), null);
  assert.deepEqual(geminiUsage({ usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 34 } }), { input_tokens: 12, output_tokens: 34 });
  assert.deepEqual(geminiUsage({ usageMetadata: { promptTokenCount: '12' } }), { input_tokens: null, output_tokens: null });
});

test('relayGeminiStream re-emits text deltas then done with usage', async () => {
  // CRLF line endings and an event split across chunks must still parse.
  const first = sse(chunk('Hel')).replace(/\n/g, '\r\n');
  const second = sse(chunk('lo', { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } }));
  const { response } = upstreamOf([first.slice(0, 10), first.slice(10), ': keep-alive\n\n', 'data: not json\n\n', second, 'data: [DONE]\n\n']);
  const res = relayGeminiStream(response, 'gemini-2.5-flash');
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await events(res), [
    { type: 'text', text: 'Hel' },
    { type: 'text', text: 'lo' },
    { type: 'done', model: 'gemini-2.5-flash', usage: { input_tokens: 3, output_tokens: 2 } },
  ]);
});

test('relayGeminiStream: upstream error event becomes a generic error', async () => {
  const { response } = upstreamOf([sse(chunk('partial')), sse({ error: { message: 'API key not valid: AIza...' } }), sse(chunk('never'))]);
  const out = await events(relayGeminiStream(response, 'm'));
  assert.deepEqual(out, [{ type: 'text', text: 'partial' }, { type: 'error', error: 'The model stream failed. Please retry.' }]);
  assert.ok(!JSON.stringify(out).includes('AIza'), 'upstream error text must not leak');
});

test('relayGeminiStream: whitespace-only or empty output is an error', async () => {
  const { response } = upstreamOf([sse(chunk('  ')), sse({ candidates: [] })]);
  const out = await events(relayGeminiStream(response, 'm'));
  assert.deepEqual(out.at(-1), { type: 'error', error: 'The model returned no text. Please retry.' });
});

test('relayGeminiStream: broken upstream connection becomes an interrupted error', async () => {
  const { response } = upstreamOf([sse(chunk('a'))], { failAfter: true });
  const out = await events(relayGeminiStream(response, 'm'));
  assert.deepEqual(out, [{ type: 'text', text: 'a' }, { type: 'error', error: 'The model stream was interrupted. Please retry.' }]);
});

test('relayGeminiStream: client cancel cancels the upstream body', async () => {
  const never = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { never.cancelledFlag = true; } });
  const res = relayGeminiStream(new Response(never), 'm');
  await res.body.cancel();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(never.cancelledFlag, true);
});

test('relayGeminiStream: a `data: null` event is skipped like any other junk', async () => {
  const { response } = upstreamOf(['data: null\n\n', sse(chunk('ok')), 'data: [DONE]\n\n']);
  const out = await events(relayGeminiStream(response, 'gemini-2.5-flash'));
  assert.deepEqual(out.map((e) => e.type), ['text', 'done']);
});
