import test from 'node:test';
import assert from 'node:assert/strict';
import * as run from '../api/run.js';
import { advanceLocal } from '../api/_conjure-local.js';
import { createJob } from '../api/_conjure.js';
import { FreeAllowanceUsed } from '../api/_ai-budget.js';

const spent = { AI: { run: async () => { throw new FreeAllowanceUsed(); } } };
const post = (body) => new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

for (const [name, extra] of [['plain', {}], ['streamed', { stream: true }], ['think', { mode: 'think' }], ['with tools', { plugins: ['calculator'] }]]) {
  test(`a used-up free allowance is explained, not "please retry" (${name} run)`, async () => {
    const res = await run.POST(post({ task: 'hello', ...extra }), spent);
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /free daily AI allowance is used up/);
  });
}

test('a forecast fails at once with the allowance message', async () => {
  const { job } = createJob({ question: 'Will the launch go well?', seed: 'A product launches next week to a market that has waited a year for it.' });
  const next = await advanceLocal({ ...job, sim: null }, async () => { throw new FreeAllowanceUsed(); }, 'm');
  assert.equal(next.status, 'failed');
  assert.match(next.error, /free daily AI allowance is used up/);
});
