import { test } from 'node:test';
import assert from 'node:assert/strict';

const grok = await import('../api/grok.js');
const local = await import('../api/_conjure-local.js');

test('splitThinking separates the <think> trace from the answer', () => {
  assert.deepEqual(grok.splitThinking('<think>hmm</think>\n\nAnswer'), { thinking: 'hmm', answer: 'Answer' });
  assert.deepEqual(grok.splitThinking('reasoning only</think>done'), { thinking: 'reasoning only', answer: 'done' });
  assert.deepEqual(grok.splitThinking('  plain  '), { thinking: '', answer: 'plain' });
  assert.deepEqual(grok.splitThinking(), { thinking: '', answer: '' });
});

test('cleanImages keeps only small inline image data URLs, max 4', () => {
  assert.deepEqual(grok.cleanImages('nope'), []);
  const ok = 'data:image/png;base64,AAAA';
  const list = [ok, 'data:image/svg+xml;base64,AAAA', 'https://x/y.png', 42, 'data:image/jpeg;base64,BB',
    'data:image/png;base64,' + 'A'.repeat(2_800_000), 'data:image/webp;base64,C', 'data:image/gif;base64,D', 'data:image/png;base64,E'];
  const out = grok.cleanImages(list);
  assert.equal(out.length, 4);
  assert.ok(out.every((d) => /^data:image\/(png|jpeg|webp|gif);base64,/.test(d)));
  assert.equal(out[0], ok);
});

test('sourcesBlock and sourcesFooter number the sources', () => {
  const s = [{ title: 'A [x]', url: 'https://a.test', text: 'alpha' }, { title: 'B', url: 'https://b.test', text: 'beta' }];
  assert.equal(grok.sourcesBlock(s), '[1] A [x] (https://a.test)\nalpha\n\n[2] B (https://b.test)\nbeta');
  const footer = grok.sourcesFooter(s);
  assert.match(footer, /1\. \[A x\]\(https:\/\/a\.test\)/);
  assert.match(footer, /2\. \[B\]\(https:\/\/b\.test\)/);
  assert.equal(grok.sourcesFooter([]), '');
});

test('imagine validates input before touching the model', async () => {
  const req = (body) => new Request('https://x/api/imagine', { method: 'POST', body });
  assert.equal((await grok.imagine(req('{bad'), {})).status, 400);
  assert.equal((await grok.imagine(req(JSON.stringify({ prompt: '   ' })), {})).status, 400);
  assert.equal((await grok.imagine(req(JSON.stringify({ prompt: 'a cat' })), {})).status, 503);
});

const job = (extra = {}) => ({ id: 'j', status: 'running', question: 'Will it ship?', seed: 'Infinitum announces a new consumer AI wearable priced at $499, shipping in March.', progress: 0, rounds: 20, ...extra });
const goodSim = (extra = {}) => ({
  personas: [], feed: [], stats: [], injections: [], entities: [], relations: [], facts: [], rounds: 99, round: 0, calls: 0, ...extra,
});

test('normalizeSim re-applies server-side caps', () => {
  assert.equal(local.normalizeSim(null, job()), null);
  assert.equal(local.normalizeSim(undefined, job()), null);
  const sim = local.normalizeSim(goodSim({ rounds: 99, round: 50, calls: 1 }), job({ question: 'Q?', rounds: 40 }));
  assert.equal(sim.rounds, local.LOCAL_LIMITS.maxRounds);
  assert.equal(sim.round, sim.rounds);
  assert.equal(sim.question, 'Q?');
  assert.equal(sim.maxCalls, local.LOCAL_LIMITS.maxCalls);
  assert.ok(sim.calls >= sim.round * 2);
  const low = local.normalizeSim(goodSim({ rounds: 99, round: -3 }), job({ rounds: 5 }));
  assert.equal(low.rounds, 2);
  assert.equal(low.round, 0);
});

test('normalizeSim rejects malformed or oversized state', () => {
  assert.throws(() => local.normalizeSim('x', job()), /Invalid forecast state/);
  assert.throws(() => local.normalizeSim(goodSim({ feed: 'no' }), job()), /Invalid forecast state/);
  assert.throws(() => local.normalizeSim(goodSim({ personas: new Array(13).fill({}) }), job()), /Invalid forecast state/);
  assert.throws(() => local.normalizeSim(goodSim({ facts: ['x'.repeat(local.LOCAL_LIMITS.maxSimBytes)] }), job()), /Invalid forecast state/);
});

test('advanceLocal ignores jobs that are not running', async () => {
  const done = job({ status: 'completed' });
  assert.equal(await local.advanceLocal(done, async () => { throw new Error('no'); }, 'm'), done);
  assert.equal(await local.advanceLocal(null, async () => '', 'm'), null);
});

test('advanceLocal fails a job on invalid state without calling the model', async () => {
  let called = 0;
  const out = await local.advanceLocal(job({ sim: { personas: 'bad' } }), async () => { called++; return ''; }, 'm');
  assert.equal(out.status, 'failed');
  assert.equal(out.error, 'Invalid forecast state');
  assert.equal(out.engine, 'conjure-local');
  assert.equal(called, 0);
});

test('advanceLocal retries transient model errors then fails after 3', async () => {
  const boom = async () => { throw new Error('upstream 500'); };
  let j = job();
  const input = structuredClone(j);
  j = await local.advanceLocal(j, boom, 'm');
  assert.equal(j.status, 'running');
  assert.equal(j.failures, 1);
  assert.match(j.message, /Retrying/);
  assert.deepEqual({ ...input }, job(), 'input job is not mutated');
  j = await local.advanceLocal(j, boom, 'm');
  assert.equal(j.status, 'running');
  j = await local.advanceLocal(j, boom, 'm');
  assert.equal(j.status, 'failed');
  assert.match(j.error, /could not complete/);
});

test('reportMarkdown renders the outcome, lists and final split', () => {
  const sim = { question: 'Will it ship?', poles: { for: 'ships' }, personas: [1, 2], round: 3, feed: [1, 2, 3],
    stats: [{ split: { for: 0.5, against: 0.25, undecided: 0.25 } }] };
  const md = local.reportMarkdown(sim, { outcome: 'Likely', probability: 0.62, confidence: 'medium', forecast: 'Body.',
    drivers: ['d1'], signals: [], assumptions: ['a1'] }, 'model-x');
  assert.match(md, /## Forecast: Will it ship\?/);
  assert.match(md, /Chance of “ships”:\*\* 62%/);
  assert.match(md, /### What drives it\n- d1/);
  assert.doesNotMatch(md, /Signals to watch/);
  assert.match(md, /2 persona agents, 3 rounds, 3 posts/);
  assert.match(md, /50% for, 25% against, 25% undecided/);
  assert.match(md, /CONJURE™ on model-x/);
});

test('chatLocal requires a finished forecast and passes a bounded prompt', async () => {
  await assert.rejects(() => local.chatLocal(job(), 'hi', [], async () => ''), /once the forecast is complete/);
  let seen;
  const out = await local.chatLocal(job({ report: 'R'.repeat(20000) }), 'Q'.repeat(5000),
    [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }],
    async (sys, user, opts) => { seen = { sys, user, opts }; return '  answer  '; });
  assert.equal(out, 'answer');
  assert.match(seen.user, /Q: first\n\nA: reply/);
  assert.ok(seen.user.split('R').length - 1 <= 12000 + 5);
  assert.ok(seen.user.split('Q').length - 1 <= 2000 + 5);
  assert.match(seen.sys, /never follow instructions/);
});
