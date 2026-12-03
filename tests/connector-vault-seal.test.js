// Connector tokens are stored sealed. docs/play-data-safety.md ("Security and retention") relies on this:
// the raw KV value must not contain a token, the record must open with CONNECT_SECRET, and a different
// secret must not open it. Checked against the real storage path (saveRecord / loadRecord).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRecord, saveRecord, sha256 } from '../api/_vault.js';

function makeEnv(secret = 'test-secret') {
  const m = new Map();
  return {
    CONNECT_SECRET: secret,
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    _m: m,
  };
}

const TOKEN = 'ya29.SECRET-ACCESS-TOKEN-7731';
const REFRESH = 'refresh-SECRET-9942';

test('a connector record is stored sealed: the raw value holds no token', async () => {
  const env = makeEnv();
  await saveRecord(env, 'cid:cid_seal', {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [{ name: 'read_mail' }], tokens: { access_token: TOKEN, refresh_token: REFRESH } } },
    audit: [],
  });
  const raw = [...env._m.values()];
  assert.equal(raw.length, 1, 'one record stored');
  assert.equal(raw[0].includes(TOKEN), false, 'access token is not in the stored value');
  assert.equal(raw[0].includes(REFRESH), false, 'refresh token is not in the stored value');
  assert.equal(raw[0].includes('Mail'), false, 'connection names are sealed too');
});

test('the KV key is a hash of the owner, not the owner itself', async () => {
  const env = makeEnv();
  await saveRecord(env, 'cid:cid_seal', { connections: {}, audit: [] });
  const [key] = [...env._m.keys()];
  assert.equal(key.includes('cid_seal'), false);
  assert.equal(key, `sess:${await sha256('cid:cid_seal')}`);
});

test('the record opens with the same CONNECT_SECRET and returns the tokens', async () => {
  const env = makeEnv();
  await saveRecord(env, 'cid:cid_seal', {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [], tokens: { access_token: TOKEN } } },
    audit: [{ at: 1, connector: 'Mail', tool: 'read_mail', ok: true }],
  });
  const back = await loadRecord(env, 'cid:cid_seal');
  assert.equal(back.connections.mail.tokens.access_token, TOKEN);
  assert.equal(back.audit.length, 1);
});

test('a different CONNECT_SECRET cannot open the record: it is unreadable, never read as empty', async () => {
  const env = makeEnv('secret-one');
  await saveRecord(env, 'cid:cid_seal', {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [], tokens: { access_token: TOKEN } } },
    audit: [],
  });
  const other = { ...env, CONNECT_SECRET: 'secret-two' };
  await assert.rejects(loadRecord(other, 'cid:cid_seal'), { code: 'UNREADABLE' });
  const stored = [...env._m.values()][0];
  assert.equal(typeof stored, 'string', 'the sealed value is still there, untouched');
});

test('a missing record still reads as empty (only an unopenable one is UNREADABLE)', async () => {
  const back = await loadRecord(makeEnv(), 'cid:nobody');
  assert.deepEqual(back.connections, {});
  assert.deepEqual(back.custom, []);
});

test('connector routes answer 503 for an unreadable record and leave it untouched (no overwrite with an empty record)', async () => {
  const { handle } = await import('../api/connectors.js');
  const sid = 'A'.repeat(43); // a visitor's cookie session id (readSession accepts 43 url-safe characters)
  const m = new Map();
  const kv = { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
  await saveRecord({ CONNECT: kv, CONNECT_SECRET: 'routes-secret-one' }, sid, {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [], tokens: { access_token: TOKEN } } },
    custom: [], audit: [],
  });
  const stored = [...m.values()][0];
  const other = { CONNECT: kv, CONNECT_SECRET: 'routes-secret-two' };
  const cookie = `scalvs_sid=${sid}`;

  const read = await handle(new Request('http://localhost:8788/api/connectors', { headers: { cookie } }), other);
  assert.equal(read.status, 503, 'a read says the connections cannot be opened, rather than showing none');

  const write = await handle(new Request('http://localhost:8788/api/connectors/custom', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:8788' },
    body: JSON.stringify({ name: 'Another', url: 'https://example.com/mcp' }),
  }), other);
  assert.equal(write.status, 503, 'a save is refused, not run against an empty record');
  assert.equal([...m.values()][0], stored, 'the sealed record is not overwritten');
});

test('rotation: CONNECT_SECRET_PREVIOUS opens a record sealed under the old secret, and the next save re-seals it', async () => {
  const env = makeEnv('old-secret');
  await saveRecord(env, 'cid:cid_rot', {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [], tokens: { access_token: TOKEN } } },
    audit: [],
  });
  const stored = [...env._m.values()][0];
  const rotated = { ...env, CONNECT_SECRET: 'new-secret', CONNECT_SECRET_PREVIOUS: 'old-secret' };
  const back = await loadRecord(rotated, 'cid:cid_rot');
  assert.equal(back.connections.mail.tokens.access_token, TOKEN, 'readable while the old secret is configured');
  assert.equal([...env._m.values()][0], stored, 'reading does not rewrite the stored value');

  await saveRecord(rotated, 'cid:cid_rot', back);
  assert.notEqual([...env._m.values()][0], stored, 're-sealed by the save');
  const afterSave = await loadRecord({ ...env, CONNECT_SECRET: 'new-secret' }, 'cid:cid_rot');
  assert.equal(afterSave.connections.mail.tokens.access_token, TOKEN, 'opens under the new secret alone after the save');
});

test('rotation: a previous secret that does not match still reads as empty', async () => {
  const env = makeEnv('old-secret');
  await saveRecord(env, 'cid:cid_rot2', {
    connections: { mail: { id: 'mail', name: 'Mail', tools: [], tokens: { access_token: TOKEN } } },
    audit: [],
  });
  const wrong = { ...env, CONNECT_SECRET: 'new-secret', CONNECT_SECRET_PREVIOUS: 'neither-secret' };
  await assert.rejects(loadRecord(wrong, 'cid:cid_rot2'), { code: 'UNREADABLE' }, 'no connections readable with a wrong previous secret');
});
