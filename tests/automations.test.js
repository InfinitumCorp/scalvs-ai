import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRun, handle, runDue } from '../api/automations.js';

const env = { CONNECT_SECRET: 'unit-test-secret' };
const ORIGIN = 'https://scalvs.ai';

function call(method, path, body, cookie, headers = {}) {
  return handle(new Request(ORIGIN + path, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

test('nextRun: hourly adds an hour; daily lands on the chosen UTC hour', () => {
  const from = Date.UTC(2026, 11, 6, 10, 30);
  assert.equal(nextRun({ every: 'hour' }, from), from + 3600e3);
  assert.equal(nextRun({ every: 'day', hour: 12 }, from), Date.UTC(2026, 11, 6, 12));
  assert.equal(nextRun({ every: 'day', hour: 9 }, from), Date.UTC(2026, 11, 7, 9));
  assert.equal(nextRun({ every: 'day' }, from), Date.UTC(2026, 11, 7, 9));
});

test('nextRun: weekly is about a week out and at the chosen hour', () => {
  const from = Date.UTC(2026, 11, 6, 10, 30);
  const n = nextRun({ every: 'week', hour: 8 }, from);
  assert.equal(new Date(n).getUTCHours(), 8);
  assert.ok(n - from > 6 * 86400e3 - 1 && n - from <= 7 * 86400e3);
});

test('create validates, cleans input and sets a session cookie', async () => {
  const bad = await call('POST', '/api/automations', { name: 'x' });
  assert.equal(bad.status, 400);
  const res = await call('POST', '/api/automations', {
    task: '  check news  ', every: 'bogus', hour: 99, mode: 'weird', name: 'n'.repeat(200),
  });
  assert.equal(res.status, 201);
  assert.match(res.headers.get('set-cookie'), /scalvs_sid=/);
  const { automation: a } = await res.json();
  assert.equal(a.task, 'check news');
  assert.equal(a.every, 'day');
  assert.equal(a.hour, 9);
  assert.equal(a.mode, 'auto');
  assert.equal(a.name.length, 80);
  assert.equal(a.enabled, true);
});

test('automations are private to the session, toggle and delete work', async () => {
  const created = await call('POST', '/api/automations', { task: 'daily brief', every: 'hour' });
  const cookie = cookieOf(created);
  const { automation: a } = await created.json();

  const mine = await (await call('GET', '/api/automations', undefined, cookie)).json();
  assert.equal(mine.automations.length, 1);
  const other = await (await call('GET', '/api/automations')).json();
  assert.equal(other.automations.length, 0);

  const off = await (await call('POST', `/api/automations/${a.id}`, { enabled: false }, cookie)).json();
  assert.equal(off.automation.enabled, false);
  assert.equal((await call('POST', '/api/automations/nope', { enabled: true }, cookie)).status, 404);

  assert.equal((await (await call('DELETE', `/api/automations/${a.id}`, undefined, cookie)).json()).ok, true);
  assert.equal((await (await call('GET', '/api/automations', undefined, cookie)).json()).automations.length, 0);
});

test('cross-site writes are refused and the per-owner cap holds', async () => {
  const x = await call('POST', '/api/automations', { task: 't' }, undefined, { origin: 'https://evil.example' });
  assert.equal(x.status, 403);
  const first = await call('POST', '/api/automations', { task: 't0' });
  const cookie = cookieOf(first);
  for (let i = 1; i < 20; i++) assert.equal((await call('POST', '/api/automations', { task: `t${i}` }, cookie)).status, 201);
  const over = await call('POST', '/api/automations', { task: 'one too many' }, cookie);
  assert.equal(over.status, 400);
});

test('run now records a result and keeps at most 10 runs; runDue skips disabled ones', async () => {
  const created = await call('POST', '/api/automations', { task: 'summarise', every: 'hour' });
  const cookie = cookieOf(created);
  const { automation: a } = await created.json();
  let last;
  for (let i = 0; i < 12; i++) last = (await (await call('POST', `/api/automations/${a.id}/run`, undefined, cookie)).json()).automation;
  assert.equal(last.runs.length, 10);
  assert.equal(typeof last.runs[0].ok, 'boolean');
  assert.ok(last.lastRun >= last.runs[0].at);
  assert.ok(last.next > Date.now());

  await call('POST', `/api/automations/${a.id}`, { enabled: false }, cookie);
  const before = (await (await call('GET', '/api/automations', undefined, cookie)).json()).automations[0].lastRun;
  await runDue(env);
  const after = (await (await call('GET', '/api/automations', undefined, cookie)).json()).automations[0].lastRun;
  assert.equal(after, before);
});
