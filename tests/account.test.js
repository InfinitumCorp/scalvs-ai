// /api/account/summary: counts of what SCALVS holds for a signed-in Cumulus ID, never the content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountHandler, syncCounts } from '../api/account.js';
import { createSyncHandler } from '../api/sync.js';
import { saveRecord } from '../api/_vault.js';
import { tokenSubject } from '../src/sync.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t); // the real verifier is covered in scalvs-agent.test.js
const ORIGIN = 'https://scalvs.test';

function makeEnv() {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}
const agent = (id, name, extra = {}) => ({ id, name, template: 'researcher', role: 'Researcher', instructions: '', tools: [], memory: true, approval: false, schedule: 'none', createdAt: 1, ...extra });

const summaryFor = async (handle, env, sub) => {
  const res = await handle(new Request(`${ORIGIN}/api/account/summary`, { headers: sub ? { authorization: `Bearer ${tokenFor(sub)}` } : {} }), env);
  return { status: res.status, text: await res.text() };
};

test('needs a Cumulus ID; other methods are refused', async () => {
  const env = makeEnv();
  const handle = createAccountHandler({ verify });
  assert.equal((await summaryFor(handle, env, null)).status, 401);
  const post = await handle(new Request(`${ORIGIN}/api/account/summary`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_a')}` }, body: '{}' }), env);
  assert.equal(post.status, 405);
});

test('a new account reports nothing held', async () => {
  const env = makeEnv();
  const handle = createAccountHandler({ verify });
  const { status, text } = await summaryFor(handle, env, 'cid_new');
  assert.equal(status, 200);
  const { summary } = JSON.parse(text);
  assert.equal(summary.syncedAt, null);
  assert.equal(summary.sync, null);
  assert.equal(summary.automations.total, 0);
  assert.equal(summary.connectors.apps, 0);
  assert.equal(summary.audit, 0);
});

test('counts what is held and leaks no names, tasks, memories or tokens', async () => {
  const env = makeEnv();
  const sync = createSyncHandler({ verify });
  const save = await sync(new Request(`${ORIGIN}/api/sync`, {
    method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_a')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ base: null, doc: {
      agents: [agent('agt_1', 'Atlas Secret Name'), agent('agt_2', 'Second')],
      teams: [],
      vault: [{ id: 'mem_1', text: 'Private memory text', products: ['SCALVS.ai'] }],
    } }),
  }), env);
  assert.equal(save.status, 200);

  await env.CONNECT.put('auto:cid:cid_a', JSON.stringify([{
    id: 'auto_1', name: 'Morning digest', task: 'Summarise my private inbox', enabled: true,
    next: Date.now() + 3_600_000, runs: [{ at: Date.now() - 60_000, ok: true, output: 'secret output' }],
  }]));
  await saveRecord(env, 'cid:cid_a', {
    connections: { c1: { id: 'c1', name: 'Mail', tools: [{ name: 'send_mail' }, { name: 'list_mail' }], tokens: { access_token: 'tok-secret' } } },
    audit: [{ at: 1, connector: 'Mail', tool: 'list_mail', ok: true }],
  });

  const handle = createAccountHandler({ verify });
  const { status, text } = await summaryFor(handle, env, 'cid_a');
  assert.equal(status, 200);
  const { summary } = JSON.parse(text);
  assert.equal(typeof summary.syncedAt, 'number');
  assert.deepEqual(summary.sync, { agents: 2, teams: 0, vault: 1, runs: 0, forecasts: 0 });
  assert.equal(summary.automations.total, 1);
  assert.equal(summary.automations.active, 1);
  assert.equal(summary.automations.runs, 1);
  assert.equal(summary.connectors.apps, 1);
  assert.equal(summary.connectors.tools, 2);
  assert.equal(summary.audit, 1);
  for (const secret of ['Atlas Secret Name', 'Private memory text', 'Summarise my private inbox', 'secret output', 'tok-secret', 'Morning digest', 'send_mail']) {
    assert.equal(text.includes(secret), false, `summary must not include ${secret}`);
  }
});

test('one account never sees another account\'s counts', async () => {
  const env = makeEnv();
  await env.CONNECT.put('auto:cid:cid_a', JSON.stringify([{ id: 'x', name: 'A', task: 't', enabled: true, runs: [] }]));
  const handle = createAccountHandler({ verify });
  const { summary } = JSON.parse((await summaryFor(handle, env, 'cid_b')).text);
  assert.equal(summary.automations.total, 0);
});

test('syncCounts: null without a copy, per-collection counts with one', () => {
  assert.equal(syncCounts(null), null);
  assert.deepEqual(syncCounts({ agents: [1, 2, 3] }), { agents: 3, teams: 0, vault: 0, runs: 0, forecasts: 0 });
});
