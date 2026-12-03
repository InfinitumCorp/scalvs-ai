// Tool policy: first matching rule wins, writes ask by default, bad rules fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateToolPolicy, validateToolPolicy, POLICY_EFFECTS } from '../src/tool-policy.js';

test('with no rules, reads are allowed and writes ask for approval', () => {
  assert.equal(evaluateToolPolicy([], { app: 'gmail', tool: 'search', mode: 'read' }), 'allow');
  assert.equal(evaluateToolPolicy([], { app: 'gmail', tool: 'send', mode: 'write' }), 'ask');
});

test('a call with no mode is treated as a write (fails closed)', () => {
  assert.equal(evaluateToolPolicy([], { app: 'gmail', tool: 'search' }), 'ask');
  assert.equal(evaluateToolPolicy([], { app: 'gmail', tool: 'search', mode: 'delete' }), 'ask');
});

test('the first matching rule wins, in order', () => {
  const rules = [
    { app: 'gmail', tool: 'send_email', effect: 'deny' },
    { app: 'gmail', effect: 'allow' },
  ];
  assert.equal(evaluateToolPolicy(rules, { app: 'gmail', tool: 'send_email', mode: 'write' }), 'deny');
  assert.equal(evaluateToolPolicy(rules, { app: 'gmail', tool: 'draft', mode: 'write' }), 'allow');
  assert.equal(evaluateToolPolicy(rules, { app: 'calendar', tool: 'draft', mode: 'write' }), 'ask');
});

test('a trailing * matches a tool name prefix', () => {
  const rules = [{ tool: 'send_*', effect: 'ask' }];
  assert.equal(evaluateToolPolicy(rules, { app: 'x', tool: 'send_email', mode: 'read' }), 'ask');
  assert.equal(evaluateToolPolicy(rules, { app: 'x', tool: 'read_send', mode: 'read' }), 'allow');
});

test('mode narrows a rule', () => {
  const rules = [{ mode: 'read', effect: 'allow' }];
  assert.equal(evaluateToolPolicy(rules, { app: 'x', tool: 'list', mode: 'read' }), 'allow');
  assert.equal(evaluateToolPolicy(rules, { app: 'x', tool: 'list', mode: 'write' }), 'ask');
});

test('an unknown effect on a matching rule denies', () => {
  assert.equal(evaluateToolPolicy([{ app: 'x', effect: 'always' }], { app: 'x', tool: 'a', mode: 'read' }), 'deny');
});

test('non-object rules are skipped and a missing list is treated as empty', () => {
  assert.equal(evaluateToolPolicy([null, 'allow', { effect: 'deny', app: 'other' }], { app: 'x', tool: 'a', mode: 'read' }), 'allow');
  assert.equal(evaluateToolPolicy(undefined, { app: 'x', tool: 'a', mode: 'read' }), 'allow');
});

test('validateToolPolicy accepts a good list and reports each bad rule', () => {
  assert.deepEqual(validateToolPolicy([{ app: 'gmail', tool: 'send_*', mode: 'write', effect: 'ask' }]), []);
  const problems = validateToolPolicy([
    { effect: 'maybe' },
    { app: '', effect: 'allow' },
    { tool: 3, effect: 'deny' },
    { effect: 'allow', mode: 'delete' },
    'allow',
  ]);
  assert.equal(problems.length, 5);
  assert.match(problems[0], /rule 0 has effect "maybe"/);
  assert.match(problems[1], /rule 1 app/);
  assert.match(problems[2], /rule 2 tool/);
  assert.match(problems[3], /rule 3 mode/);
  assert.match(problems[4], /rule 4 must be an object/);
});

test('validateToolPolicy rejects a non-array policy', () => {
  assert.deepEqual(validateToolPolicy({ effect: 'allow' }), ['policy must be an array of rules']);
  assert.deepEqual(POLICY_EFFECTS, ['allow', 'ask', 'deny']);
});
