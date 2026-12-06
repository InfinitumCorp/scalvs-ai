import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readSession, sessionCookie, randomId, sha256, loadRecord, saveRecord, putPending, takePending, checkUrl,
} from '../api/_vault.js';

const env = { CONNECT_SECRET: 'unit-test-secret' };

test('session cookie round trips and rejects malformed ids', () => {
  const sid = randomId(32);
  assert.equal(sid.length, 43);
  const req = new Request('https://scalvs.ai/', { headers: { cookie: `a=b; scalvs_sid=${sid}; c=d` } });
  assert.equal(readSession(req), sid);
  assert.equal(readSession(new Request('https://scalvs.ai/', { headers: { cookie: 'scalvs_sid=short' } })), null);
  assert.equal(readSession(new Request('https://scalvs.ai/')), null);
  assert.match(sessionCookie(sid, req), /HttpOnly; SameSite=Lax.*; Secure$/);
  assert.doesNotMatch(sessionCookie(sid, new Request('http://localhost/')), /Secure/);
});

test('records are sealed per session and unreadable with another secret', async () => {
  const sid = randomId(32);
  await saveRecord(env, sid, { connections: { notion: { token: 't' } }, custom: [] });
  assert.equal((await loadRecord(env, sid)).connections.notion.token, 't');
  assert.deepEqual((await loadRecord({ CONNECT_SECRET: 'other' }, sid)).connections, {});
  assert.deepEqual((await loadRecord(env, randomId(32))).connections, {});
});

test('pending OAuth state is single use', async () => {
  await putPending(env, 'state-1', { verifier: 'v' });
  assert.deepEqual(await takePending(env, 'state-1'), { verifier: 'v' });
  assert.equal(await takePending(env, 'state-1'), null);
});

test('sha256 is stable and url-safe', async () => {
  assert.equal(await sha256('x'), await sha256('x'));
  assert.match(await sha256('x'), /^[A-Za-z0-9_-]{43}$/);
});

test('checkUrl blocks private ranges and credentials, allows local only when enabled', () => {
  for (const bad of ['https://172.20.0.1/', 'https://100.64.0.1/', 'https://[::1]/', 'https://u:p@example.com/',
    'https://x.internal/', 'https://2130706433/', 'http://example.com/']) {
    assert.throws(() => checkUrl(bad, {}), undefined, bad);
  }
  assert.equal(checkUrl('http://localhost:8787/', { SCALVS_ALLOW_LOCAL: '1' }).hostname, 'localhost');
  assert.throws(() => checkUrl('http://localhost:8787/', {}));
});
