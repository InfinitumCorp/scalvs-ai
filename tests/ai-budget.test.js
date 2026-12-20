// The shared Workers AI ledger: SCALVS.ai is refused, not billed, past the account's free allowance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

function ledger(limit) {
  let used = 0;
  const stub = {
    reserve: async (_l, amount) => (used + amount > limit ? { ok: false, used, limit } : ((used += amount), { ok: true, used, limit })),
    settle: async (_d, reserved, actual) => { used = used - reserved + actual; },
  };
  return { ns: { idFromName: () => 'daily', get: () => stub }, used: () => used };
}

const ctx = { waitUntil: (p) => p };
const imagine = (env) =>
  worker.fetch(new Request('https://scalvs.test/api/imagine', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'a lighthouse at dawn' }) }), env, ctx);

test('past the free allowance a model route answers 429 and the model is not called', async () => {
  let ran = false;
  const env = { AI: { run: async () => { ran = true; return {}; } }, AI_BUDGET: ledger(0).ns, ASSETS: { fetch: () => new Response('') } };
  const res = await imagine(env);
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /free daily AI allowance is used up/);
  assert.equal(ran, false);
});

test('within the allowance the call goes through and is charged', async () => {
  const l = ledger(1000);
  const env = { AI: { run: async () => ({ image: 'aGVsbG8=' }) }, AI_BUDGET: l.ns, ASSETS: { fetch: () => new Response('') } };
  const res = await imagine(env);
  assert.notEqual(res.status, 429);
  assert.equal(l.used(), 100); // image calls keep their flat reservation
});

test('a vision call with a large inline image reserves a bounded amount, not one token per base64 character', async () => {
  const { worstCase, DAILY_NEURONS, IMAGE_INPUT_TOKENS } = await import('../api/_ai-budget.js');
  const photo = `data:image/jpeg;base64,${'A'.repeat(400_000)}`; // a 1280 px JPEG is about this size
  const input = { messages: [{ role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, { type: 'image_url', image_url: { url: photo } }] }], max_tokens: 2000 };
  const cost = worstCase('@cf/meta/llama-4-scout-17b-16e-instruct', input);
  assert.ok(cost < DAILY_NEURONS / 4, `one photo reserved ${cost} neurons`);
  const noImage = worstCase('@cf/meta/llama-4-scout-17b-16e-instruct', { ...input, messages: [{ role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }] }] });
  assert.ok(cost > noImage, 'the image still costs something');
  assert.equal(IMAGE_INPUT_TOKENS, 2500);
});

test('text that only starts with "data:" is counted character by character', async () => {
  const { worstCase } = await import('../api/_ai-budget.js');
  const model = '@cf/openai/gpt-oss-20b';
  const task = `data:text/plain, summarise this\n${'word '.repeat(20_000)}`;
  const cost = (content) => worstCase(model, { messages: [{ role: 'user', content }], max_tokens: 10 });
  assert.ok(cost(task) > cost('summarise this') * 100);
  // A url field that isn't a whole base64 image is counted too.
  const url = `data:image/png;base64,AAAA then ${'word '.repeat(20_000)}`;
  assert.ok(cost([{ type: 'image_url', image_url: { url } }]) > cost('summarise this') * 100);
});

test('worstCase reserves the default reply for a null or non-object input instead of throwing', async () => {
  const { worstCase } = await import('../api/_ai-budget.js');
  const model = '@cf/openai/gpt-oss-20b';
  const base = worstCase(model, {});
  assert.ok(base > 0);
  assert.equal(worstCase(model, null), base);
  assert.equal(worstCase(model, 'hi'), base);
});
