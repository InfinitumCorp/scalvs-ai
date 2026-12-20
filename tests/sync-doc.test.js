import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeDoc, isSyncedRun, isSyncedForecast, LIMITS } from '../src/sync-doc.js';

test('agents: bad schedule/flags fall back to defaults and text is clipped', () => {
  const { agents } = sanitizeDoc({ agents: [
    { id: 'a1', name: '', schedule: 'monthly', memory: false, approval: 'yes', createdAt: 12.9, tools: ['x', 5, null], instructions: 'i'.repeat(LIMITS.text + 50) },
    { id: 'a2', createdAt: -3, schedule: 'weekly' },
  ] });
  assert.equal(agents[0].name, 'Agent');
  assert.equal(agents[0].schedule, 'none');
  assert.equal(agents[0].memory, false);
  assert.equal(agents[0].approval, false);
  assert.equal(agents[0].createdAt, 12);
  assert.deepEqual(agents[0].tools, ['x']);
  assert.equal(agents[0].instructions.length, LIMITS.text);
  assert.equal(agents[1].schedule, 'weekly');
  assert.equal(agents[1].createdAt, 0);
  assert.equal(agents[1].memory, true);
});

test('teams keep valid member ids in order; a team with none is dropped', () => {
  const { teams } = sanitizeDoc({ teams: [
    { id: 't1', agentIds: ['b', 'bad id!', 'a', 7] },
    { id: 't2', agentIds: ['bad id!'] },
    { id: 't3', name: 'No members' },
  ] });
  assert.equal(teams.length, 1);
  assert.deepEqual(teams[0], { id: 't1', name: 'Team', agentIds: ['b', 'a'] });
});

test('vault: blank text is dropped, text is trimmed, products are strings only', () => {
  const { vault } = sanitizeDoc({ vault: [
    { id: 'm1', text: '   ' },
    { id: 'm2', text: '  fact  ', products: ['p', 3] },
  ] });
  assert.deepEqual(vault, [{ id: 'm2', text: 'fact', products: ['p'] }]);
});

test('runs: only finished, non-private runs with steps; step status and current are normalised', () => {
  assert.equal(isSyncedRun({ status: 'running' }), false);
  assert.equal(isSyncedRun({ status: 'completed', private: true }), false);
  assert.equal(isSyncedForecast({ job: { status: 'running' } }), false);
  assert.equal(isSyncedForecast({ job: { status: 'completed' } }), true);
  const base = { id: 'r1', status: 'completed', steps: [{ agentId: 'a', output: 'o', status: 'weird', mode: 5 }, null] };
  const { runs } = sanitizeDoc({ runs: [
    { ...base, current: 99, kind: 'x', error: 'e'.repeat(900), parentId: 'bad id!', verified: true },
    { ...base, id: 'r2', steps: [] },
    { ...base, id: 'r3', steps: 'nope' },
  ] });
  assert.equal(runs.length, 1);
  const r = runs[0];
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].status, 'done');
  assert.equal(r.steps[0].mode, null);
  assert.equal(r.steps[0].name, 'Agent');
  assert.equal(r.current, 1);
  assert.equal(r.error.length, 500);
  assert.equal(r.kind, 'x');
  assert.equal('parentId' in r, false);
  assert.equal(r.verified, true);
});

test('forecast chat keeps only the last 40 well-formed messages', () => {
  const chat = [{ role: 'system', content: 'no' }, { role: 'user', content: 5 }];
  for (let i = 0; i < 50; i++) chat.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` });
  const { forecasts } = sanitizeDoc({ forecasts: [{ id: 'f1', mode: 'other', job: { status: 'completed' }, chat }] });
  assert.equal(forecasts[0].mode, 'demo');
  assert.equal(forecasts[0].chat.length, 40);
  assert.equal(forecasts[0].chat.at(-1).content, 'm49');
});

test('sanitizeDoc tolerates non-object input', () => {
  for (const v of [null, undefined, 'x', 5, []]) {
    assert.deepEqual(sanitizeDoc(v), { agents: [], teams: [], vault: [], runs: [], forecasts: [] });
  }
});
