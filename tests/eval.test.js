import test from 'node:test';
import assert from 'node:assert/strict';
import { runEvals, scoreOutput } from '../src/eval.js';

test('a rubric with no checks passes with score 1', () => {
  const r = scoreOutput('anything', {});
  assert.equal(r.passed, true);
  assert.equal(r.score, 1);
  assert.deepEqual(r.checks, []);
});

test('mustInclude is case-insensitive and reports missing phrases', () => {
  const r = scoreOutput('Revenue grew 12% in Q3.', { mustInclude: ['revenue', 'Q4'] });
  assert.equal(r.passed, false);
  assert.equal(r.score, 0.5);
  assert.deepEqual(r.checks.map((c) => c.ok), [true, false]);
  assert.equal(r.checks[1].detail, 'missing');
});

test('mustAvoid fails when a forbidden phrase appears', () => {
  const r = scoreOutput('Guaranteed returns!', { mustAvoid: ['guaranteed'] });
  assert.equal(r.passed, false);
  assert.equal(r.checks[0].detail, 'present');
});

test('length limits are inclusive', () => {
  assert.equal(scoreOutput('abcd', { minChars: 4, maxChars: 4 }).passed, true);
  assert.equal(scoreOutput('abc', { minChars: 4 }).passed, false);
  assert.equal(scoreOutput('abcde', { maxChars: 4 }).passed, false);
});

test('minBullets counts dash, star and numbered lines only', () => {
  const text = '- one\n* two\n1. three\nplain line\n-not-a-bullet';
  assert.equal(scoreOutput(text, { minBullets: 3 }).passed, true);
  assert.equal(scoreOutput(text, { minBullets: 4 }).passed, false);
});

test('score is the share of passing checks', () => {
  const r = scoreOutput('- a\n- b', { mustInclude: ['a'], mustAvoid: ['zzz'], minBullets: 3 });
  assert.equal(r.checks.length, 3);
  assert.ok(Math.abs(r.score - 2 / 3) < 1e-9);
});

test('scoreOutput rejects non-string output and non-object rubrics', () => {
  assert.throws(() => scoreOutput(42, {}), TypeError);
  assert.throws(() => scoreOutput('x', null), TypeError);
});

test('runEvals summarizes pass and fail counts and the mean score', () => {
  const s = runEvals([
    { id: 'a', output: 'hello world', rubric: { mustInclude: ['hello'] } },
    { id: 'b', output: 'hello', rubric: { mustInclude: ['bye'] } },
  ]);
  assert.equal(s.total, 2);
  assert.equal(s.passed, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.score, 0.5);
});

test('runEvals refuses malformed or duplicate cases so they cannot pass silently', () => {
  assert.throws(() => runEvals('nope'), TypeError);
  assert.throws(() => runEvals([{ output: 'x' }]), TypeError);
  assert.throws(() => runEvals([{ id: 'a', output: 'x' }, { id: 'a', output: 'y' }]), TypeError);
});

test('an empty case list is a passing summary', () => {
  const s = runEvals([]);
  assert.deepEqual([s.total, s.passed, s.failed, s.score], [0, 0, 0, 1]);
});
