// Client request for in-app account deletion (src/account-data.js), checked against the real
// POST /api/account/delete handler. Store rules section 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteAccountData, DELETE_CONFIRMATION, DELETE_ENDPOINT } from '../src/account-data.js';
import { createDeleteHandler } from '../api/account.js';
import { loadRecord, saveRecord } from '../api/_vault.js';
import { tokenSubject } from '../src/sync.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (sub) => `${b64({ alg: 'ES256' })}.${b64({ sub })}.sig`;
const verify = async (t) => tokenSubject(t);
const ORIGIN = 'https://scalvs.test';

function makeEnv() {
  const m = new Map();
  return { CONNECT_SECRET: 'test-secret', CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }, _m: m };
}

const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('sends a bearer-authenticated POST with the explicit DELETE confirmation', async () => {
  const seen = [];
  const fetchFn = async (url, init) => { seen.push({ url, init }); return jsonRes(200, { deleted: { sync: true, automations: true, connectors: true } }); };
  const out = await deleteAccountData({ token: 'tok-abc', fetch: fetchFn });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, DELETE_ENDPOINT);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.authorization, 'Bearer tok-abc');
  assert.deepEqual(JSON.parse(seen[0].init.body), { confirm: DELETE_CONFIRMATION });
  assert.equal(seen[0].init.credentials, 'omit');
  assert.deepEqual(out, { ok: true, deleted: { sync: true, automations: true, connectors: true } });
});

test('sends nothing without a token or without the confirmation', async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return jsonRes(200, {}); };
  const noToken = await deleteAccountData({ token: null, fetch: fetchFn });
  assert.equal(noToken.ok, false);
  assert.equal(noToken.status, 401);
  const noConfirm = await deleteAccountData({ token: 'tok', confirm: 'yes', fetch: fetchFn });
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.status, 400);
  assert.equal(calls, 0);
});

test('a refusal from the server is reported, not thrown', async () => {
  const fetchFn = async () => jsonRes(401, { error: 'Sign in with Cumulus ID to delete your account data.' });
  assert.deepEqual(await deleteAccountData({ token: 'expired', fetch: fetchFn }), {
    ok: false, status: 401, error: 'Sign in with Cumulus ID to delete your account data.',
  });
});

test('a server error with no readable body still gives a plain message', async () => {
  const fetchFn = async () => new Response('<html>oops</html>', { status: 503 });
  const out = await deleteAccountData({ token: 'tok', fetch: fetchFn });
  assert.equal(out.ok, false);
  assert.equal(out.status, 503);
  assert.match(out.error, /did not go through/);
});

test('a network failure is reported, not thrown', async () => {
  const fetchFn = async () => { throw new TypeError('fetch failed'); };
  const out = await deleteAccountData({ token: 'tok', fetch: fetchFn });
  assert.equal(out.ok, false);
  assert.equal(out.status, 0);
  assert.match(out.error, /Could not reach/);
});

test('end to end: the client request deletes the account data on the real handler', async () => {
  const env = makeEnv();
  const sub = 'cid_client_delete';
  await saveRecord(env, `cid:${sub}`, { audit: [{ at: 1, connector: 'Mail', tool: 'send_mail', ok: true }] });
  const handle = createDeleteHandler({ verify });
  const fetchFn = (path, init) => handle(new Request(ORIGIN + path, init), env);

  const out = await deleteAccountData({ token: tokenFor(sub), fetch: fetchFn });
  assert.equal(out.ok, true);
  assert.deepEqual(out.deleted, { sync: true, automations: true, connectors: true });
  const after = await loadRecord(env, `cid:${sub}`);
  assert.deepEqual(after.connections, {});
  assert.deepEqual(after.audit ?? [], []);
});

test('end to end: without a valid Cumulus ID the handler refuses and nothing is removed', async () => {
  const env = makeEnv();
  const sub = 'cid_keep';
  await saveRecord(env, `cid:${sub}`, { audit: [] });
  const handle = createDeleteHandler({ verify: async () => null });
  const fetchFn = (path, init) => handle(new Request(ORIGIN + path, init), env);

  const out = await deleteAccountData({ token: tokenFor(sub), fetch: fetchFn });
  assert.equal(out.ok, false);
  assert.equal(out.status, 401);
  assert.notEqual(await loadRecord(env, `cid:${sub}`), null);
});
