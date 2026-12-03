// POST /api/account/delete: removes what SCALVS holds for one Cumulus ID account (synced copy, automations,
// connector record with its tokens and audit trail), and nothing else. Store rules section 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountHandler, createDeleteHandler } from '../api/account.js';
import { createSyncHandler } from '../api/sync.js';
import { loadRecord, saveRecord } from '../api/_vault.js';
import { tokenSubject } from '../src/sync.js';

const auto = await import('../api/automations.js');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t);
const ORIGIN = 'https://scalvs.test';
const auth = (sub) => ({ authorization: `Bearer ${tokenFor(sub)}` });

function makeEnv() {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}
const agent = (id, name) => ({ id, name, template: 'researcher', role: 'Researcher', instructions: '', tools: [], memory: true, approval: false, schedule: 'none', createdAt: 1 });

async function seed(env, sub, name) {
  await createSyncHandler({ verify })(new Request(`${ORIGIN}/api/sync`, {
    method: 'POST', headers: { ...auth(sub), 'content-type': 'application/json' },
    body: JSON.stringify({ base: null, doc: { agents: [agent(`agt_${sub}`, name)], teams: [], vault: [] } }),
  }), env);
  auto.useCidVerifier(verify);
  const made = await auto.handle(new Request(`${ORIGIN}/api/automations`, {
    method: 'POST', headers: { ...auth(sub), 'content-type': 'application/json' }, body: JSON.stringify({ task: `${name} task`, every: 'day' }),
  }), env);
  assert.equal(made.status, 201);
  await saveRecord(env, `cid:${sub}`, {
    connections: { c1: { id: 'c1', name: 'Mail', tools: [{ name: 'send_mail' }], tokens: { access_token: `tok-${name}` } } },
    audit: [{ at: 1, connector: 'Mail', tool: 'send_mail', ok: true }],
  });
}

const summary = async (env, sub) => {
  const res = await createAccountHandler({ verify })(new Request(`${ORIGIN}/api/account/summary`, { headers: auth(sub) }), env);
  return (await res.json()).summary;
};
const del = (env, sub, body, method = 'POST') => createDeleteHandler({ verify })(new Request(`${ORIGIN}/api/account/delete`, {
  method, headers: { ...(sub ? auth(sub) : {}), 'content-type': 'application/json' }, body: method === 'GET' || body === undefined ? undefined : JSON.stringify(body),
}), env);

test('needs a Cumulus ID, POST only, and an explicit confirm', async () => {
  const env = makeEnv();
  await seed(env, 'cid_a', 'Alpha');
  assert.equal((await del(env, null, { confirm: 'DELETE' })).status, 401);
  assert.equal((await del(env, 'cid_a', { confirm: 'DELETE' }, 'GET')).status, 405);
  assert.equal((await del(env, 'cid_a', undefined)).status, 400);
  assert.equal((await del(env, 'cid_a', { confirm: 'yes' })).status, 400);
  // Nothing was removed by any of the refused calls.
  const s = await summary(env, 'cid_a');
  assert.equal(s.sync.agents, 1);
  assert.equal(s.automations.total, 1);
  assert.equal(s.connectors.apps, 1);
});

test('deleting removes the account\'s synced copy, automations and connector record', async () => {
  const env = makeEnv();
  await seed(env, 'cid_a', 'Alpha');
  const res = await del(env, 'cid_a', { confirm: 'DELETE' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { deleted: { sync: true, automations: true, connectors: true } });

  const after = await summary(env, 'cid_a');
  assert.equal(after.syncedAt, null);
  assert.equal(after.sync, null);
  assert.equal(after.automations.total, 0);
  assert.equal(after.connectors.apps, 0);
  assert.equal(after.audit, 0);
  assert.deepEqual((await loadRecord(env, 'cid:cid_a')).connections, {});
});

test('another account is untouched by a deletion', async () => {
  const env = makeEnv();
  await seed(env, 'cid_a', 'Alpha');
  await seed(env, 'cid_b', 'Bravo');
  assert.equal((await del(env, 'cid_a', { confirm: 'DELETE' })).status, 200);
  const b = await summary(env, 'cid_b');
  assert.equal(b.sync.agents, 1);
  assert.equal(b.automations.total, 1);
  assert.equal(b.connectors.apps, 1);
  assert.equal(b.audit, 1);
});

test('the delete response names nothing and holds no tokens', async () => {
  const env = makeEnv();
  await seed(env, 'cid_a', 'Alpha Secret Name');
  const text = await (await del(env, 'cid_a', { confirm: 'DELETE' })).text();
  for (const secret of ['Alpha Secret Name', 'tok-Alpha', 'Alpha task']) assert.equal(text.includes(secret), false, secret);
});

test('a deletion with nothing held is a harmless success', async () => {
  const env = makeEnv();
  const res = await del(env, 'cid_new', { confirm: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal((await summary(env, 'cid_new')).automations.total, 0);
});

test('automations made through the real handler are counted in the account summary', async () => {
  const env = makeEnv();
  await seed(env, 'cid_a', 'Alpha');
  // Regression: the summary and export used to read the automations under a key the handler never wrote.
  assert.equal((await summary(env, 'cid_a')).automations.total, 1);
});
