import { test } from 'node:test';
import assert from 'node:assert/strict';

const eng = await import('../api/_conjure-engine.ts');

const SEED = 'A new regulation was announced today that affects many small businesses in the region.';
const WORLD = JSON.stringify({
  summary: 'Reg news', poles: { for: 'passes', against: 'fails' },
  entities: [{ id: 'e1', name: 'Council', kind: 'organization', description: 'd' }, { id: 'e2', name: 'Shops', kind: 'weird', description: 'd' }],
  relations: [{ from: 'e1', to: 'e2', type: 'regulates' }, { from: 'e1', to: 'nope', type: 'x' }],
  facts: ['fact one', '', 'fact two'],
});
const personas = (names) => JSON.stringify({ personas: names.map((n, i) => ({ name: n, entityId: i ? 'zz' : 'e1', role: 'r', traits: 't', goals: 'g', stance: 5, influence: 99 })) });

function scripted(replies) {
  const calls = [];
  const fn = async (system, user, opts) => { calls.push({ system, user, opts }); const r = replies.shift(); if (r === undefined) throw new Error('no more replies'); return typeof r === 'function' ? r(user) : r; };
  fn.calls = calls;
  return fn;
}

test('parseJson tolerates prose/fences, braces in strings, arrays; rejects bad input', () => {
  assert.deepEqual(eng.parseJson('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(eng.parseJson('x {"a":"}{ \\" }","b":{"c":2}} tail'), { a: '}{ " }', b: { c: 2 } });
  assert.deepEqual(eng.parseJson('list: [1,[2],3]'), [1, [2], 3]);
  assert.throws(() => eng.parseJson('no json here'), eng.ConjureError);
  assert.throws(() => eng.parseJson('{"a": [1,'), /incomplete/);
});

test('estimateCalls sums world, persona batches, rounds and report', () => {
  const e = eng.estimateCalls(24, 5);
  assert.deepEqual(e.breakdown, { world: 1, personas: 2, rounds: 5 * 2, report: 6 });
  assert.equal(e.calls, 19);
  assert.equal(eng.estimateCalls(4, 1).breakdown.personas, 1);
});

test('createSimulation validates question, seed and sanitises the model world', async () => {
  const never = scripted([]);
  await assert.rejects(eng.createSimulation(never, { id: 's', question: ' ', seed: SEED }), /Ask a question/);
  await assert.rejects(eng.createSimulation(never, { id: 's', question: 'q', seed: 'short' }), /seed material/);
  assert.equal(never.calls.length, 0);

  const c = scripted([WORLD, personas(['Ann', 'Bob', 'Cy', 'Di'])]);
  const sim = await eng.createSimulation(c, { id: 's1', question: 'Will it pass?', seed: SEED, agents: 1, rounds: 999, now: new Date('2026-01-01T00:00:00Z') });
  assert.equal(sim.rounds, 20);
  assert.equal(sim.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(sim.entities[1].kind, 'group');
  assert.equal(sim.relations.length, 1);
  assert.deepEqual(sim.facts, ['fact one', 'fact two']);
  assert.equal(sim.personas.length, 4);
  assert.equal(sim.personas[0].entityId, 'e1');
  assert.equal(sim.personas[1].entityId, undefined);
  assert.equal(sim.personas[0].stance, 1);
  assert.equal(sim.personas[0].influence, 5);
  assert.equal(sim.calls, 2);
  assert.equal(sim.stats.length, 1);
  assert.equal(sim.stats[0].round, 0);
});

test('createSimulation errors: no entities, too few agents, call budget', async () => {
  await assert.rejects(eng.createSimulation(scripted([JSON.stringify({ entities: [] })]), { id: 's', question: 'q', seed: SEED }), /anyone involved/);
  await assert.rejects(eng.createSimulation(scripted([WORLD, personas(['Solo']), personas([])]), { id: 's', question: 'q', seed: SEED, agents: 4 }), /enough agents/);
});

async function makeSim(rounds = 2) {
  const c = scripted([WORLD, personas(['Ann', 'Bob', 'Cy', 'Di'])]);
  return eng.createSimulation(c, { id: 'sim', question: 'Will it pass?', seed: SEED, agents: 4, rounds, maxCalls: 50 });
}

test('inject validates and schedules events at least one round ahead', async () => {
  const sim = await makeSim();
  assert.throws(() => eng.inject(sim, '  '), /Describe the event/);
  eng.inject(sim, 'Breaking news');
  eng.inject(sim, 'Later', 2);
  eng.inject(sim, 'Too early', -5);
  assert.deepEqual(sim.injections.map((i) => i.round), [1, 2, 1]);
  sim.status = 'done';
  assert.throws(() => eng.inject(sim, 'x'), /finished/);
});

test('step applies actions, clamps stance, ignores bad targets/dupes, tracks stats', async () => {
  const sim = await makeSim(1);
  eng.inject(sim, 'Big event');
  const complete = scripted([JSON.stringify({ actions: [
    { agentId: 'a1', action: 'post', text: 'hello', stanceShift: 5, thought: 'why' },
    { agentId: 'a1', action: 'post', text: 'dupe ignored' },
    { agentId: 'a2', action: 'reply', text: 'ok', targetPostId: 'w1', stanceShift: -0.2 },
    { agentId: 'a3', action: 'like', targetPostId: 'missing' },
    { agentId: 'ghost', action: 'post', text: 'x' },
  ] })]);
  await eng.step(complete, sim);
  assert.equal(sim.round, 1);
  assert.equal(sim.status, 'done');
  assert.equal(sim.feed[0].authorId, 'world');
  const a1 = sim.personas.find((p) => p.id === 'a1');
  assert.equal(a1.stance, 1);
  assert.match(a1.memory[0], /^R1: posted: "hello" \(why\)/);
  assert.equal(sim.feed.filter((p) => p.authorId === 'a1').length, 1);
  const reply = sim.feed.find((p) => p.authorId === 'a2');
  assert.equal(reply.replyTo, 'w1');
  const s = sim.stats.at(-1);
  assert.equal(s.round, 1);
  assert.equal(s.posts, 1);
  assert.equal(s.replies, 1);
  assert.ok(s.idle >= 1);
  await assert.rejects(eng.step(complete, sim), /All rounds have run/);
});

test('step refuses a round that would exceed the call budget, before calling the model', async () => {
  const sim = await makeSim();
  sim.maxCalls = sim.calls;
  const c = scripted([]);
  await assert.rejects(eng.step(c, sim), /budget/);
  assert.equal(c.calls.length, 0);
  assert.equal(sim.round, 0);
});

test('likes and reposts increment target counters', async () => {
  const sim = await makeSim(2);
  eng.inject(sim, 'News');
  await eng.step(scripted([JSON.stringify({ actions: [
    { agentId: 'a1', action: 'like', targetPostId: 'w1' }, { agentId: 'a2', action: 'repost', targetPostId: 'w1' },
  ] })]), sim);
  assert.equal(sim.feed[0].likes, 1);
  assert.equal(sim.feed[0].reposts, 1);
  assert.equal(sim.status, 'running');
});

test('fork copies state at an earlier round, rewinds, and does not mutate the original', async () => {
  const sim = await makeSim(3);
  sim.personas[0].stance = 0;
  eng.inject(sim, 'News');
  await eng.step(scripted([JSON.stringify({ actions: [{ agentId: 'a1', action: 'post', text: 'r1', stanceShift: 0.1 }] })]), sim);
  await eng.step(scripted([JSON.stringify({ actions: [{ agentId: 'a1', action: 'post', text: 'r2', stanceShift: 0.2 }] })]), sim);
  const before = sim.personas[0].stance;
  assert.throws(() => eng.fork(sim, 'f', 5), /hasn't run/);
  const f = eng.fork(sim, 'f2', 1);
  assert.equal(f.id, 'f2');
  assert.deepEqual(f.forkedFrom, { id: 'sim', round: 1 });
  assert.equal(f.round, 1);
  assert.equal(f.status, 'ready');
  assert.equal(f.calls, 0);
  assert.ok(f.feed.every((x) => x.round <= 1));
  assert.equal(f.personas[0].memory.length, 1);
  // Whether a1 acted in round 2 depends on the deterministic seed, so derive the expectation.
  const later = sim.personas[0].memory.filter((m) => m.startsWith('R2:')).reduce((t, m) => t + Number(/stance ([+-]\d+\.\d+)$/.exec(m)?.[1] ?? 0), 0);
  assert.ok(Math.abs(f.personas[0].stance - (before - later)) < 0.011);
  assert.equal(sim.round, 2);
  assert.equal(sim.personas[0].stance, before);
  assert.equal(eng.fork(sim, 'f3', 2).personas[0].stance, before);
});

test('writeReport needs a run round, budget; normalises model output', async () => {
  const sim = await makeSim(1);
  await assert.rejects(eng.writeReport(scripted([]), sim), /Run at least one round/);
  await eng.step(scripted([JSON.stringify({ actions: [] })]), sim);
  const c = scripted(['```json\n' + JSON.stringify({ outcome: 'o', probability: 7, forecast: 'f', drivers: ['d', '', 1], signals: 'bad', confidence: 'certain' }) + '\n```']);
  const r = await eng.writeReport(c, sim);
  assert.equal(r.probability, 1);
  assert.deepEqual(r.drivers, ['d']);
  assert.deepEqual(r.signals, []);
  assert.equal(r.confidence, 'low');
  assert.equal(sim.report, r);
  assert.match(c.calls[0].user, /Forecast question: Will it pass\?/);
  sim.maxCalls = sim.calls;
  await assert.rejects(eng.writeReport(scripted([]), sim), /budget/);
});

test('interview validates agent/question/budget and trims the answer', async () => {
  const sim = await makeSim();
  await assert.rejects(eng.interview(scripted([]), sim, 'zz', 'hi'), /No such agent/);
  await assert.rejects(eng.interview(scripted([]), sim, 'a1', '  '), /Ask the agent/);
  const c = scripted(['  I am Ann.  ']);
  const history = Array.from({ length: 9 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  assert.equal(await eng.interview(c, sim, 'a1', 'Who?', history), 'I am Ann.');
  assert.ok(!c.calls[0].user.includes('Q: q2\n'));
  assert.ok(c.calls[0].user.includes('Q: q3\n'));
  sim.maxCalls = sim.calls;
  await assert.rejects(eng.interview(scripted([]), sim, 'a1', 'x'), /budget/);
});
