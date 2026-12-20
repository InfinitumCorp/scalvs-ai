// Input validation for the sync record store (api/_sync-store.js): the SyncRecord Durable Object
// and the KV fallback accept only well-formed entries and keep only the known fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SyncRecord, kvSyncStore, durableSyncStore, validEntry, MAX_SEALED_CHARS } from '../api/_sync-store.js';

function makeObject(initial) {
  const data = new Map(initial === undefined ? [] : [['record', initial]]);
  const obj = new SyncRecord({ storage: { get: async (k) => data.get(k), put: async (k, v) => { data.set(k, structuredClone(v)); } } });
  const call = (body, method = 'POST') => obj.fetch(new Request('https://sync-record/', method === 'POST' ? { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) } : { method }));
  return { obj, data, call };
}

const entry = (over = {}) => ({ version: 'v_abc-123', epoch: 'e_1', updatedAt: 1700000000000, sealed: 'QUJDREVG_-', ...over });

test('validEntry: accepts the shape api/sync.js writes, rejects everything else', () => {
  assert.equal(validEntry(entry()), true);
  assert.equal(validEntry({ version: 'v1', sealed: 'abc' }), true);
  for (const bad of [
    null, 'x', [], [entry()],
    entry({ version: '' }), entry({ version: 7 }), entry({ version: 'a b' }), entry({ version: 'x'.repeat(65) }),
    entry({ epoch: 5 }), entry({ epoch: '../x' }),
    entry({ updatedAt: 'now' }), entry({ updatedAt: -1 }), entry({ updatedAt: Infinity }),
    entry({ sealed: '' }), entry({ sealed: 5 }), entry({ sealed: 'has space' }), entry({ sealed: '<script>' }),
    entry({ sealed: 'A'.repeat(MAX_SEALED_CHARS + 1) }),
  ]) assert.equal(validEntry(bad), false, JSON.stringify(bad)?.slice(0, 80));
  assert.equal(validEntry(entry({ sealed: 'A'.repeat(MAX_SEALED_CHARS) })), true);
});

test('SyncRecord: only POST with a JSON object body; bad ops, bases and entries are 400', async () => {
  const { call, data } = makeObject();
  const get = await call(null, 'GET');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  for (const body of ['not json', '[]', 'null', '"read"', { op: 'delete' }, { op: 'write', base: null }, { op: 'write', base: 5, entry: entry() },
    { op: 'write', base: 'bad base!', entry: entry() }, { op: 'write', base: null, entry: entry({ version: '' }) }, { op: 'write', base: null, entry: [] }]) {
    const res = await call(body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(data.size, 0);
});

test('SyncRecord: write stores only known fields and keeps the compare-and-set', async () => {
  const { call, data } = makeObject();
  const first = await (await call({ op: 'write', base: null, entry: { ...entry(), extra: 'x'.repeat(1000), other: 1 } })).json();
  assert.deepEqual(first, { ok: true });
  assert.deepEqual(Object.keys(data.get('record')).sort(), ['epoch', 'sealed', 'updatedAt', 'version']);
  const stale = await (await call({ op: 'write', base: null, entry: entry({ version: 'v2' }) })).json();
  assert.equal(stale.ok, false);
  assert.equal(stale.current.version, 'v_abc-123');
  const next = await (await call({ op: 'write', base: 'v_abc-123', entry: entry({ version: 'v2' }) })).json();
  assert.deepEqual(next, { ok: true });
  assert.equal((await (await call({ op: 'read' })).json()).current.version, 'v2');
});

test('SyncRecord: a damaged stored value reads as no record and can be replaced on base null', async () => {
  const { call, data } = makeObject({ version: 42, sealed: null });
  assert.deepEqual(await (await call({ op: 'read' })).json(), { current: null });
  assert.deepEqual(await (await call({ op: 'write', base: null, entry: entry() })).json(), { ok: true });
  assert.equal(data.get('record').version, 'v_abc-123');
});

test('durableSyncStore.read drops an invalid record returned by the object', async () => {
  const ns = { idFromName: (n) => n, get: () => ({ fetch: async () => Response.json({ current: { version: '', sealed: 'x' } }) }) };
  assert.equal(await durableSyncStore(ns).read('k'), null);
});

test('durableSyncStore: a null or non-JSON object reply reads as no record and a write as not ok', async () => {
  for (const reply of [() => Response.json(null), () => Response.json([1]), () => new Response('nope')]) {
    const ns = { idFromName: (n) => n, get: () => ({ fetch: async () => reply() }) };
    const store = durableSyncStore(ns);
    assert.equal(await store.read('k'), null);
    assert.notEqual((await store.write('k', null, {})).ok, true);
  }
});

test('kvSyncStore: refuses bad entries and bases, strips unknown fields', async () => {
  const m = new Map();
  const env = { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } } };
  const store = kvSyncStore(env);
  await assert.rejects(store.write('k', null, entry({ sealed: '' })), /bad entry/);
  await assert.rejects(store.write('k', 7, entry()), /bad entry/);
  assert.deepEqual(await store.write('k', null, { ...entry(), junk: true }), { ok: true });
  const saved = await store.read('k');
  assert.equal(saved.version, 'v_abc-123');
  assert.equal('junk' in saved, false);
});
