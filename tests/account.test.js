// /api/account/summary: counts of what SCALVS holds for a signed-in Cumulus ID, never the content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountHandler, createDeleteHandler, createExportHandler, exportAccountData, syncCounts } from '../api/account.js';
import { createSyncHandler } from '../api/sync.js';
import { loadRecord, saveRecord } from '../api/_vault.js';
import { automationOwner } from '../api/automations.js';
import { tokenSubject } from '../src/sync.js';

const auto = await import('../api/automations.js');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t); // the real verifier is covered in scalvs-agent.test.js
const ORIGIN = 'https://scalvs.test';
// Where an account's automations are stored (the same hashed owner api/automations.js uses).
const autoKey = async (cid) => `auto:${await automationOwner(cid)}`;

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
  assert.equal(summary.policy, 0);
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

  await env.CONNECT.put(await autoKey('cid_a'), JSON.stringify([{
    id: 'auto_1', name: 'Morning digest', task: 'Summarise my private inbox', enabled: true,
    next: Date.now() + 3_600_000, runs: [{ at: Date.now() - 60_000, ok: true, output: 'secret output' }],
  }]));
  await saveRecord(env, 'cid:cid_a', {
    connections: { c1: { id: 'c1', name: 'Mail', tools: [{ name: 'send_mail' }, { name: 'list_mail' }], tokens: { access_token: 'tok-secret' } } },
    audit: [{ at: 1, connector: 'Mail', tool: 'list_mail', ok: true }],
    policy: [{ effect: 'deny', app: 'c1', tool: 'send_*', mode: 'write' }, { effect: 'allow', app: 'c1', mode: 'read' }],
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
  assert.equal(summary.policy, 2);
  for (const secret of ['Atlas Secret Name', 'Private memory text', 'Summarise my private inbox', 'secret output', 'tok-secret', 'Morning digest', 'send_mail']) {
    assert.equal(text.includes(secret), false, `summary must not include ${secret}`);
  }
});

test('one account never sees another account\'s counts', async () => {
  const env = makeEnv();
  await env.CONNECT.put(await autoKey('cid_a'), JSON.stringify([{ id: 'x', name: 'A', task: 't', enabled: true, runs: [] }]));
  const handle = createAccountHandler({ verify });
  const { summary } = JSON.parse((await summaryFor(handle, env, 'cid_b')).text);
  assert.equal(summary.automations.total, 0);
});

test('syncCounts: null without a copy, per-collection counts with one', () => {
  assert.equal(syncCounts(null), null);
  assert.deepEqual(syncCounts({ agents: [1, 2, 3] }), { agents: 3, teams: 0, vault: 0, runs: 0, forecasts: 0 });
});

const exportFor = async (handle, env, sub, method = 'GET') => {
  const res = await handle(new Request(`${ORIGIN}/api/account/export`, { method, headers: sub ? { authorization: `Bearer ${tokenFor(sub)}` } : {} }), env);
  return { status: res.status, text: await res.text() };
};

test('export needs a Cumulus ID and is GET only', async () => {
  const env = makeEnv();
  const handle = createExportHandler({ verify });
  assert.equal((await exportFor(handle, env, null)).status, 401);
  assert.equal((await exportFor(handle, env, 'cid_a', 'POST')).status, 405);
});

test('a new account exports empty collections, not a crash', async () => {
  const env = makeEnv();
  const { status, text } = await exportFor(createExportHandler({ verify }), env, 'cid_new');
  assert.equal(status, 200);
  const { export: data } = JSON.parse(text);
  assert.equal(typeof data.exportedAt, 'number');
  assert.equal(data.sync, null);
  assert.deepEqual(data.automations, []);
  assert.deepEqual(data.connectors, { apps: [], custom: [] });
  assert.deepEqual(data.audit, []);
});

test('export holds the person\'s own content and never tokens or bookkeeping', async () => {
  const env = makeEnv();
  await createSyncHandler({ verify })(new Request(`${ORIGIN}/api/sync`, {
    method: 'POST', headers: { authorization: `Bearer ${tokenFor('cid_a')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ base: null, doc: { agents: [agent('agt_1', 'Atlas Export Name')], teams: [], vault: [{ id: 'mem_1', text: 'Exported memory text', products: [] }] } }),
  }), env);
  await env.CONNECT.put(await autoKey('cid_a'), JSON.stringify([{
    id: 'auto_1', name: 'Exported digest', task: 'Export this task', enabled: true, cid: 'cid_a', fromBrowser: false,
    failStreak: 2, pausedAll: false, next: Date.now() + 3_600_000, runs: [{ at: Date.now() - 60_000, ok: true, output: 'kept output' }],
  }]));
  await saveRecord(env, 'cid:cid_a', {
    connections: { c1: {
      id: 'c1', name: 'Mail', auth: 'oauth', connectedAt: 5, error: null,
      tools: [{ name: 'send_mail', description: 'Send', inputSchema: {} }, { name: 'list_mail', description: 'List' }],
      perms: { send_mail: false }, tokens: { access_token: 'tok-export-secret', refresh_token: 'refresh-export-secret' }, oauth: { client_secret: 'client-export-secret' },
    } },
    custom: [{ id: 'cu1', name: 'My MCP', url: 'https://mcp.example.test/mcp' }],
    audit: [{ at: 7, connector: 'Mail', tool: 'list_mail', ok: true, via: 'run' }],
    policy: [{ effect: 'deny', app: 'c1', tool: 'send_*', mode: 'write', note: 'bookkeeping-not-exported' }],
  });

  const { status, text } = await exportFor(createExportHandler({ verify }), env, 'cid_a');
  assert.equal(status, 200);
  const { export: data } = JSON.parse(text);

  assert.deepEqual(data.sync.agents.map((a) => a.name), ['Atlas Export Name']);
  assert.equal(data.sync.vault[0].text, 'Exported memory text');
  assert.equal(data.automations.length, 1);
  assert.equal(data.automations[0].task, 'Export this task');
  assert.equal(data.automations[0].runs[0].output, 'kept output');
  assert.equal('cid' in data.automations[0], false);
  assert.equal('failStreak' in data.automations[0], false);
  assert.equal('pausedAll' in data.automations[0], false);
  assert.deepEqual(data.connectors.apps, [{
    id: 'c1', name: 'Mail', auth: 'oauth', connectedAt: 5, error: null,
    tools: [
      { name: 'send_mail', description: 'Send', readOnly: false, enabled: false },
      { name: 'list_mail', description: 'List', readOnly: true, enabled: true },
    ],
  }]);
  assert.deepEqual(data.connectors.custom, [{ id: 'cu1', name: 'My MCP', url: 'https://mcp.example.test/mcp' }]);
  assert.deepEqual(data.audit, [{ at: 7, connector: 'Mail', tool: 'list_mail', ok: true, via: 'run' }]);
  assert.deepEqual(data.policy, [{ effect: 'deny', app: 'c1', tool: 'send_*', mode: 'write' }]);
  assert.equal(text.includes('bookkeeping-not-exported'), false, 'policy export keeps only the rule keys');
  for (const secret of ['tok-export-secret', 'refresh-export-secret', 'client-export-secret']) {
    assert.equal(text.includes(secret), false, `export must not include ${secret}`);
  }
});

test('export is per account: another account gets none of it', async () => {
  const env = makeEnv();
  await env.CONNECT.put('auto:cid:cid_a', JSON.stringify([{ id: 'x', name: 'A', task: 'only for a', enabled: true, runs: [] }]));
  const { export: data } = JSON.parse((await exportFor(createExportHandler({ verify }), env, 'cid_b')).text);
  assert.deepEqual(data.automations, []);
});

test('exportAccountData is pure: no copy and no record give empty parts', () => {
  const data = exportAccountData({ doc: null, automations: undefined, connectorRecord: undefined, at: 9 });
  assert.deepEqual(data, { exportedAt: 9, sync: null, automations: [], connectors: { apps: [], custom: [] }, policy: [], audit: [] });
});
