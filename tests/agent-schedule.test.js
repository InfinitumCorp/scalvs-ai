import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleKey, syncAgentSchedule } from '../src/agent-schedule.js';

const agent = { id: 'a1', name: 'N', role: 'R', instructions: 'I', tools: ['Web search'], schedule: 'daily' };

test('scheduleKey: null/undefined agent and missing fields are stable', () => {
  assert.equal(scheduleKey(null), JSON.stringify(['none']));
  assert.equal(scheduleKey(undefined), JSON.stringify(['none']));
  assert.deepEqual(JSON.parse(scheduleKey({ name: 'x' })), ['none', 'x', null, null, false]);
});

test('scheduleKey: changes only for fields that matter to a run', () => {
  const k = scheduleKey(agent);
  assert.equal(scheduleKey({ ...agent, id: 'other', tools: ['Web search', 'Calc'] }), k);
  assert.notEqual(scheduleKey({ ...agent, instructions: 'J' }), k);
  assert.notEqual(scheduleKey({ ...agent, schedule: 'weekly' }), k);
  assert.notEqual(scheduleKey({ ...agent, tools: [] }), k);
});

test('syncAgentSchedule: skips unscheduled or unchanged agents, posts otherwise', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return { ok: true, json: async () => ({ ok: true }) }; };
  const opts = { fetch, token: () => 'tok', hour: 5 };
  assert.equal(await syncAgentSchedule({ ...agent, schedule: 'none' }, { ...agent, schedule: 'none' }, opts), null);
  assert.equal(await syncAgentSchedule(agent, { ...agent }, opts), null);
  assert.equal(calls.length, 0);
  await syncAgentSchedule(agent, null, opts);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'api/automations/agent/a1');
  assert.equal(calls[0][1].headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(calls[0][1].body).schedule, 'none');
  assert.equal(JSON.parse(calls[0][1].body).hour, 5);
});

test('syncAgentSchedule: surfaces the server error or a status fallback', async () => {
  const mk = (status, body) => ({ fetch: async () => ({ ok: false, status, json: async () => { if (body === undefined) throw new Error('bad'); return body; } }), token: () => null, hour: 0 });
  await assert.rejects(syncAgentSchedule(null, agent, mk(400, { error: 'nope' })), /nope/);
  await assert.rejects(syncAgentSchedule(null, agent, mk(502, undefined)), /\(502\)/);
  await assert.rejects(syncAgentSchedule(null, agent, mk(500, { error: { x: 1 } })), /\(500\)/);
});

test('syncAgentSchedule: switching a scheduled agent to none posts "none"; ids are URL-encoded; no token sends no authorization', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return { ok: true, json: async () => null }; };
  const odd = { ...agent, id: 'a/b c' };
  const out = await syncAgentSchedule(odd, { ...odd, schedule: 'none' }, { fetch, token: () => null, hour: 3 });
  assert.deepEqual(out, {}); // an empty body still resolves to an object
  assert.equal(calls[0][0], 'api/automations/agent/a%2Fb%20c');
  assert.equal('authorization' in calls[0][1].headers, false);
  const body = JSON.parse(calls[0][1].body);
  assert.equal(body.schedule, 'none');
  assert.equal(body.agent.name, 'N');
});

test('syncAgentSchedule: a changed schedule on an already scheduled agent is re-sent', async () => {
  let n = 0;
  const fetch = async () => { n++; return { ok: true, json: async () => ({ ok: true }) }; };
  await syncAgentSchedule(agent, { ...agent, schedule: 'weekly' }, { fetch, token: () => null, hour: 0 });
  assert.equal(n, 1);
});
