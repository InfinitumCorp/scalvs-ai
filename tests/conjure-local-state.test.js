// The local forecast state round-trips through the browser: a damaged copy is refused before any model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceLocal } from '../api/_conjure-local.js';

const personas = () => Array.from({ length: 3 }, (_, i) => ({ id: `a${i + 1}`, name: `P${i + 1}`, role: 'r', traits: 't', goals: 'g', stance: 0, influence: 3, memory: [] }));
const stats = [{ round: 0, posts: 0, replies: 0, likes: 0, reposts: 0, idle: 0, meanStance: 0, split: { for: 0, against: 0, undecided: 1 } },
  { round: 2, posts: 0, replies: 0, likes: 0, reposts: 0, idle: 3, meanStance: 0, split: { for: 0, against: 0, undecided: 1 } }];
const sim = (over = {}) => ({ id: 'fc_t', question: 'q', poles: { for: 'y', against: 'n' }, seedSummary: '', entities: [], relations: [], facts: [],
  personas: personas(), feed: [], injections: [], round: 2, rounds: 2, stats, status: 'done', calls: 4, maxCalls: 30, ...over });
const job = (s) => ({ status: 'running', question: 'q', seed: 's', rounds: 10, progress: 80, sim: s });
const report = JSON.stringify({ outcome: 'o', probability: 0.5, forecast: 'f', drivers: [], signals: [], assumptions: [], confidence: 'low' });

test('a sound finished simulation gets its report', async () => {
  const next = await advanceLocal(job(sim()), async () => report, 'm');
  assert.equal(next.status, 'completed');
  assert.match(next.report, /Chance of “y”/);
});

for (const [what, over] of [
  ['poles missing', { poles: undefined }],
  ['a persona without a numeric stance', { personas: [...personas().slice(1), { ...personas()[0], stance: 'high' }] }],
  ['a null persona', { personas: [null, ...personas().slice(1)] }],
  ['a stats entry without a split', { stats: [stats[0], { ...stats[1], split: null }] }],
  ['a post without text', { feed: [{ id: 'p1', round: 1, authorId: 'a1', likes: 0, reposts: 0 }] }],
]) {
  test(`${what}: refused at once, with no model call`, async () => {
    let calls = 0;
    const next = await advanceLocal(job(sim(over)), async () => { calls++; return report; }, 'm');
    assert.equal(calls, 0);
    assert.equal(next.status, 'failed');
    assert.equal(next.error, 'Invalid forecast state');
  });
}
