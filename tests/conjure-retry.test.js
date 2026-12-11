// A forecast round that fails halfway is retried from the start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceLocal } from '../api/_conjure-local.js';

test('a failed second batch leaves the simulation as it was before the round', async () => {
  const personas = Array.from({ length: 12 }, (_, i) => ({ id: `a${i + 1}`, name: `P${i + 1}`, role: 'r', traits: 't', goals: 'g', stance: 0, influence: 3, memory: [] }));
  const sim = { id: 'fc_t', question: 'q', poles: { for: 'y', against: 'n' }, seedSummary: '', entities: [], relations: [], facts: [], personas, feed: [], injections: [], round: 0, rounds: 3, stats: [], status: 'ready', calls: 1, maxCalls: 30 };
  const job = { status: 'running', question: 'q', seed: 's', progress: 30, sim };
  let calls = 0;
  const complete = async () => {
    if (++calls > 1) throw new Error('model busy');
    return JSON.stringify({ actions: personas.slice(0, 8).map((p) => ({ agentId: p.id, action: 'post', text: 'Hello', stanceShift: 0.3 })) });
  };
  const next = await advanceLocal(job, complete, 'm');
  assert.equal(calls, 2, 'the round needed two batches');
  assert.equal(next.status, 'running');
  assert.equal(next.failures, 1);
  assert.equal(next.sim.round, 0);
  assert.deepEqual(next.sim.feed, []);
  assert.ok(next.sim.personas.every((p) => p.stance === 0 && p.memory.length === 0));
});
