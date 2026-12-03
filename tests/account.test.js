// Delete account: DELETE /api/account erases the sync record, connected apps and automations of
// one Cumulus ID and nothing of another; the client wipes the device's scalvs.* keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAccountHandler } from '../api/account.js';
import { createSyncHandler } from '../api/sync.js';
import { sealRecordForTest } from './helpers/account.js';
import { deleteServerData, wipeLocal } from '../src/account.js';
import { tokenSubject } from '../src/sync.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t);
const ORIGIN = 'https://scalvs.test';

function makeEnv() {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}
const del = (handler, env, token, body = { confirm: 'delete' }, extra = {}) => handler(new Request(`${ORIGIN}/api/account`, {
  method: 'DELETE', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
}), env);

test('needs a Cumulus ID, a confirmation and the same origin', async () => {
  const env = makeEnv();
  const handle = createAccountHandler({ verify });
  assert.equal((await del(handle, env, null)).status, 401);
  assert.equal((await del(handle, env, tokenFor('cid_a'), {})).status, 400);
  assert.equal((await del(handle, env, tokenFor('cid_a'), { confirm: 'yes' })).status, 400);
  assert.equal((await del(handle, env, tokenFor('cid_a'), { confirm: 'delete' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await handle(new Request(`${ORIGIN}/api/account`, { method: 'GET' }), env)).status, 405);
});

test('erases that account\'s sync record, connected apps and automations, and only theirs', async () => {
  const env = makeEnv();
  const sync = createSyncHandler({ verify });
  const save = (cid) => sync(new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { authorization: `Bearer ${tokenFor(cid)}` }, body: JSON.stringify({ base: null, doc: { agents: [{ id: 'a1', name: 'Mine', template: 'researcher', role: 'Researcher', instructions: '', tools: [], memory: true, approval: false, schedule: 'none', createdAt: 1 }], teams: [], vault: [] } }) }), env);
  assert.equal((await save('cid_a')).status, 200);
  assert.equal((await save('cid_b')).status, 200);
  await sealRecordForTest(env, 'cid:cid_a');
  await sealRecordForTest(env, 'cid:cid_b');
  env._m.set('auto:cid:cid_a', JSON.stringify([{ id: 'x', hook: 'tok123', runs: [{ at: 1 }] }]));
  env._m.set('hook:tok123', JSON.stringify({ owner: 'cid:cid_a', id: 'x' }));
  env._m.set('auto:cid:cid_b', JSON.stringify([{ id: 'y' }]));
  const before = env._m.size;

  const res = await del(createAccountHandler({ verify }), env, tokenFor('cid_a'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deleted: true, automations: 1 });
  assert.equal(env._m.has('auto:cid:cid_a'), false);
  assert.equal(env._m.has('hook:tok123'), false);
  assert.equal(env._m.has('auto:cid:cid_b'), true);
  assert.equal(before - env._m.size, 4); // sync record, connector record, automations, hook
  // The other account still syncs its copy; the deleted one starts empty.
  const get = (cid) => sync(new Request(`${ORIGIN}/api/sync`, { headers: { authorization: `Bearer ${tokenFor(cid)}` } }), env).then((r) => r.json());
  assert.equal((await get('cid_a')).doc, null);
  assert.equal((await get('cid_b')).doc.agents[0].name, 'Mine');
});

test('deleting an account with nothing stored still succeeds', async () => {
  const res = await del(createAccountHandler({ verify }), makeEnv(), tokenFor('cid_none'));
  assert.deepEqual(await res.json(), { deleted: true, automations: 0 });
});

test('client: sends the token and the confirmation, surfaces errors', async () => {
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return new Response('{"deleted":true}', { status: 200 }); };
  await deleteServerData({ token: 'T', fetch: ok });
  assert.equal(seen.url, '/api/account');
  assert.equal(seen.init.method, 'DELETE');
  assert.equal(seen.init.headers.authorization, 'Bearer T');
  assert.deepEqual(JSON.parse(seen.init.body), { confirm: 'delete' });
  await assert.rejects(deleteServerData({ token: '', fetch: ok }), /Sign in/);
  await assert.rejects(deleteServerData({ token: 'T', fetch: async () => new Response('{"error":"nope"}', { status: 401 }) }), /nope/);
});

test('client: wipeLocal removes only scalvs.* keys', () => {
  const store = new Map([['scalvs.state.v1', '1'], ['scalvs.sync.v1', '2'], ['other', '3']]);
  const storage = { get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null, removeItem: (k) => store.delete(k) };
  assert.equal(wipeLocal(storage), 2);
  assert.deepEqual([...store.keys()], ['other']);
});

test('the Account panel and the public pages exist', () => {
  const earnings = readFileSync(new URL('../src/views/earnings.js', import.meta.url), 'utf8');
  assert.match(earnings, /data-action="delete-account"/);
  assert.match(earnings, /href="\/app-privacy"/);
  assert.match(readFileSync(new URL('../account/delete.html', import.meta.url), 'utf8'), /Delete account/);
  assert.match(readFileSync(new URL('../app-privacy.html', import.meta.url), 'utf8'), /AdMob/);
});

import { socialProviders, signInHint } from '../src/account.js';

test('sign-in hint names only the providers Cumulus ID returns', async () => {
  const f = (body, ok = true) => async () => ({ ok, json: async () => body });
  assert.deepEqual(await socialProviders({ issuer: 'https://id.example', fetch: f({ providers: [{ id: 'google' }, { id: 'amazon' }] }) }), ['Google']);
  assert.deepEqual(await socialProviders({ issuer: 'https://id.example', fetch: f(['apple', 'google']) }), ['Google', 'Apple']);
  assert.deepEqual(await socialProviders({ issuer: 'https://id.example', fetch: f({}, false) }), []);
  assert.deepEqual(await socialProviders({ issuer: 'https://id.example', fetch: async () => { throw new Error('x'); } }), []);
  assert.equal(signInHint([]), 'Use your Cumulus ID account.');
  assert.equal(signInHint(['Google', 'Apple']), 'Use your Cumulus ID, Google or Apple account.');
});
