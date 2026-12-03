import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rankModels, googleChat, hasGoogleAi, resetGoogleAiState, GoogleUnavailable } from '../api/_google-ai.js';
import { GET } from '../api/run.js';

const realFetch = globalThis.fetch;
const env0 = { ...process.env };
const MODELS = { models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-pro-preview', 'gemini-2.0-flash',
  'gemini-embedding-001', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image', 'gemini-live-2.5-flash', 'gemma-3-27b-it', 'gemma-3-4b-it', 'gemini-flash-latest']
  .map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ['generateContent'] })) };
const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const answer = { choices: [{ message: { content: 'hi' } }] };

beforeEach(() => { resetGoogleAiState(); process.env.GEMINI_API_KEY = 'test-key'; delete process.env.GEMINI_SMART_MODEL; delete process.env.GEMINI_FAST_MODEL; });
afterEach(() => { globalThis.fetch = realFetch; process.env = { ...env0 }; });

test('no key = provider absent', async () => {
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  assert.equal(hasGoogleAi(), false);
  await assert.rejects(googleChat({ body: {} }), GoogleUnavailable);
  assert.equal((await GET({}, {})).status, 200);
});

test('model list ranking per tier drops embedding/tts/image/live and prefers stable', () => {
  const ids = MODELS.models.map((m) => m.name);
  assert.deepEqual(rankModels(ids, 'smart'), ['gemini-2.5-pro', 'gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemma-3-27b-it', 'gemma-3-4b-it']);
  assert.deepEqual(rankModels(ids, 'fast').slice(0, 3), ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash']);
});

test('fails over on 429 to the next ranked model and sends the key only in headers', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/openai/chat/completions')) {
      const model = JSON.parse(init.body).model;
      return model === 'gemini-2.5-pro' ? new Response('quota', { status: 429, headers: { 'retry-after': '30' } }) : ok(answer);
    }
    return ok(MODELS);
  };
  const { model } = await googleChat({ tier: 'smart', body: { messages: [] } });
  assert.equal(model, 'gemini-3-pro-preview');
  assert.ok(calls.every((c) => !c.url.includes('test-key') && !(c.init.body || '').includes('test-key')));
  const again = await googleChat({ tier: 'smart', body: { messages: [] } });
  assert.equal(again.model, 'gemini-3-pro-preview'); // 2.5-pro still cooling
});

test('geo-block 400 cools Google for the host and throws for fail-over', async () => {
  let chatCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/openai/')) { chatCalls++; return new Response('User location is not supported for the API use.', { status: 400 }); }
    return ok(MODELS);
  };
  await assert.rejects(googleChat({ body: { messages: [] } }), GoogleUnavailable);
  await assert.rejects(googleChat({ body: { messages: [] } }), GoogleUnavailable);
  assert.equal(chatCalls, 1);
});

test('list failure falls back to static models; pins win', async () => {
  process.env.GEMINI_FAST_MODEL = 'my-pinned';
  const used = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/openai/')) { used.push(JSON.parse(init.body).model); return ok(answer); }
    return new Response('nope', { status: 500 });
  };
  await googleChat({ tier: 'fast', body: { messages: [] } });
  assert.deepEqual(used, ['my-pinned']);
  resetGoogleAiState(); process.env.GEMINI_FAST_MODEL = '';
  await googleChat({ tier: 'fast', body: { messages: [] } });
  assert.equal(used[1], 'gemini-flash-latest');
});
