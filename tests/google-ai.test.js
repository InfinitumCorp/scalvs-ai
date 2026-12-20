import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rankModels, stripThought, makeThoughtStripper, googleChat, hasGoogleAi, resetGoogleAiState, GoogleUnavailable } from '../api/_google-ai.js';
import { GET } from '../api/run.js';

const NL = String.fromCharCode(10);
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

test('filter drops every non-chat model type', () => {
  const bad = ['gemini-3-flash-tts', 'gemini-3-pro-image', 'nano-banana-pro', 'lyria-3', 'gemini-omni-flash', 'gemini-transcribe-1',
    'gemini-robotics-er-1.5', 'gemini-2.5-computer-use', 'antigravity-x', 'deep-research-pro', 'gemini-3-pro-customtools', 'text-embedding-4',
    'gemini-live-2.5-flash', 'gemini-2.5-flash-native-audio'];
  assert.deepEqual(rankModels([...bad, 'gemini-2.5-flash'], 'smart'), ['gemini-2.5-flash']);
});

const G4 = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview',
  'gemini-pro-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemma-4-26b-a4b-it', 'gemma-4-31b-it'];

test('smart order: gemini-4, newest flash, pro, gemma-4-31b, flash-lite, gemma-4-26b', () => {
  const r = rankModels(G4, 'smart');
  assert.deepEqual(r.slice(0, 4), ['gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon']);
  assert.deepEqual(r.slice(4, 8), ['gemini-3.8-flash', 'gemini-pro-latest', 'gemma-4-31b-it', 'gemini-3.5-flash-lite']);
  assert.equal(r.indexOf('gemma-4-26b-a4b-it') > r.indexOf('gemini-3.5-flash-lite'), true);
});

test('fast order: flash-lite, flash-lite-latest, gemma-4-26b, gemma-4-31b, then flash', () => {
  const r = rankModels(G4, 'fast');
  assert.deepEqual(r.slice(0, 5), ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemma-4-26b-a4b-it', 'gemma-4-31b-it', 'gemini-3.8-flash']);
});

test('stable beats preview within a family', () => {
  assert.deepEqual(rankModels(['gemini-3-flash-preview', 'gemini-2.5-flash'], 'smart'), ['gemini-2.5-flash', 'gemini-3-flash-preview']);
});

test('thought blocks are stripped, including across stream chunks', () => {
  assert.equal(stripThought(`<thought>plan</thought>${NL}Hello`), 'Hello');
  assert.equal(stripThought('<think>a</think><think>b</think>Hi'), 'Hi');
  assert.equal(stripThought('No thought <b>here</b>'), 'No thought <b>here</b>');
  const st = makeThoughtStripper();
  const out = ['<tho', 'ught>reasoning', ' more</thou', `ght>${NL}Answer`, ' ok'].map((c) => st.push(c)).join('') + st.flush();
  assert.equal(out, 'Answer ok');
  const plain = makeThoughtStripper();
  assert.equal(['Hel', 'lo'].map((c) => plain.push(c)).join('') + plain.flush(), 'Hello');
});

test('fails over on 429 to the next ranked model and sends the key only in headers', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/openai/chat/completions')) {
      const model = JSON.parse(init.body).model;
      return model === 'gemini-2.5-flash' ? new Response('quota', { status: 429, headers: { 'retry-after': '30' } }) : ok(answer);
    }
    return ok(MODELS);
  };
  const { model } = await googleChat({ tier: 'smart', body: { messages: [] } });
  assert.equal(model, 'gemini-2.5-pro');
  assert.ok(calls.every((c) => !c.url.includes('test-key') && !(c.init.body || '').includes('test-key')));
  const again = await googleChat({ tier: 'smart', body: { messages: [] } });
  assert.equal(again.model, 'gemini-2.5-pro'); // 2.5-flash still cooling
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

const chatModels = (fn) => (url, init) => String(url).includes('/openai/') ? fn(JSON.parse(init.body).model, init) : ok(MODELS);

test('zero-quota 429 cools the model for 24 h; ordinary 429 only briefly', async () => {
  const realNow = Date.now; let now = realNow();
  Date.now = () => now;
  try {
    let pro = 0;
    globalThis.fetch = chatModels((m) => {
      if (m === 'gemini-2.5-flash') { pro++; return new Response('{"error":{"message":"Quota exceeded, limit: 0"}}', { status: 429 }); }
      return ok(answer);
    });
    await googleChat({ body: { messages: [] } });
    now += 3600 * 1000 * 23; await googleChat({ body: { messages: [] } });
    assert.equal(pro, 1);
    now += 3600 * 1000 * 2; await googleChat({ body: { messages: [] } });
    assert.equal(pro, 2);
  } finally { Date.now = realNow; }
});

test('503 high demand cools ~60 s and fails over', async () => {
  const realNow = Date.now; let now = realNow();
  Date.now = () => now;
  try {
    const used = [];
    globalThis.fetch = chatModels((m) => { used.push(m); return m === 'gemini-2.5-flash' ? new Response('high demand', { status: 503 }) : ok(answer); });
    const r = await googleChat({ body: { messages: [] } });
    assert.equal(r.model, 'gemini-2.5-pro');
    now += 30000; await googleChat({ body: { messages: [] } });
    assert.equal(used.filter((m) => m === 'gemini-2.5-flash').length, 1);
    now += 40000; await googleChat({ body: { messages: [] } });
    assert.equal(used.filter((m) => m === 'gemini-2.5-flash').length, 2);
  } finally { Date.now = realNow; }
});

test('Gemma output has its thought block removed (JSON and streaming)', async () => {
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/openai/')) return ok({ models: [{ name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] }] });
    if (JSON.parse(init.body).stream) {
      const sse = ['<thought>hmm', ' ok</thought>Hi', ' there'].map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}${NL}${NL}`).join('') + `data: [DONE]${NL}${NL}`;
      return new Response(sse, { status: 200 });
    }
    return ok({ choices: [{ message: { content: '<thought>x</thought>Answer' } }] });
  };
  const j = await googleChat({ body: { messages: [] } });
  assert.equal((await j.res.json()).choices[0].message.content, 'Answer');
  const s = await googleChat({ body: { messages: [], stream: true } });
  const text = (await s.res.text()).split(NL).filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)).choices[0].delta.content).join('');
  assert.equal(text, 'Hi there');
});

test('Gemma stream: text the stripper still holds goes out before [DONE], and a last line without a newline is kept', async () => {
  globalThis.fetch = (url) => {
    if (!String(url).includes('/openai/')) return ok({ models: [{ name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] }] });
    // A short reply that is only a prefix of "<think>" stays held until the end; [DONE] has no newline.
    const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: '<' } }] })}${NL}${NL}data: [DONE]`;
    return new Response(sse, { status: 200 });
  };
  const s = await googleChat({ body: { messages: [], stream: true } });
  const lines = (await s.res.text()).split(NL).filter((l) => l.startsWith('data:'));
  assert.equal(lines.at(-1), 'data: [DONE]');
  const text = lines.filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)).choices[0].delta.content).join('');
  assert.equal(text, '<');
});

test('a non-JSON or null 200 from a Gemma model fails over to the next model, not a crash', async () => {
  for (const bad of ['<html>oops</html>', 'null']) {
    resetGoogleAiState(); process.env.GEMINI_SMART_MODEL = 'gemma-4-31b-it';
    const used = [];
    globalThis.fetch = (url, init) => {
      if (!String(url).includes('/openai/')) return ok({ models: ['gemma-4-31b-it', 'gemini-2.5-flash'].map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ['generateContent'] })) });
      const m = JSON.parse(init.body).model; used.push(m);
      return /^gemma/.test(m) ? new Response(bad, { status: 200 }) : ok(answer);
    };
    const r = await googleChat({ body: { messages: [] } });
    assert.equal(r.model.startsWith('gemma'), false);
    assert.equal((await r.res.json()).choices[0].message.content, 'hi');
    assert.ok(used.some((m) => m.startsWith('gemma')));
  }
});

test('a null or malformed entry in the model list does not discard the usable models', async () => {
  process.env.GEMINI_SMART_MODEL = 'gemini-2.5-flash';
  const used = [];
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('/openai/')) return ok({ models: [null, { supportedGenerationMethods: ['generateContent'] }, { name: 'models/x', supportedGenerationMethods: 'generateContent' }, { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] });
    used.push(JSON.parse(init.body).model);
    return ok(answer);
  };
  const r = await googleChat({ body: { messages: [] } });
  assert.equal(r.model, 'gemini-2.5-flash');
  assert.deepEqual(used, ['gemini-2.5-flash']);
});

test('a Gemma reply with a null choice entry or non-array choices is passed through, not a crash', async () => {
  for (const choices of [[null, { message: { content: '<thought>x</thought>Ok' } }], { oops: 1 }]) {
    resetGoogleAiState();
    globalThis.fetch = (url) => {
      if (!String(url).includes('/openai/')) return ok({ models: [{ name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] }] });
      return ok({ choices });
    };
    const j = await googleChat({ body: { messages: [] } });
    const body = await j.res.json();
    if (Array.isArray(choices)) assert.equal(body.choices[1].message.content, 'Ok');
    else assert.deepEqual(body.choices, choices);
  }
});
