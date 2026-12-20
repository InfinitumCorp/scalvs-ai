import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localMaster, sealLocal, openLocal } from '../src/cryptostore.js';

// Minimal in-memory IndexedDB: one database, object stores of key -> value (CryptoKeys kept by reference).
function fakeIndexedDB() {
  const stores = new Map();
  return {
    stores,
    open() {
      const req = {};
      setTimeout(() => {
        const db = {
          createObjectStore: (n) => stores.set(n, new Map()),
          transaction: (n) => {
            const tx = {};
            const store = stores.get(n);
            tx.objectStore = () => ({
              get: (k) => { const r = {}; setTimeout(() => { r.result = store.get(k); r.onsuccess?.(); }); return r; },
              put: (v, k) => { store.set(k, v); setTimeout(() => tx.oncomplete?.()); },
            });
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (!stores.has('wrap-key')) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}
const fakeStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};
async function withIdb(fn) {
  const prev = globalThis.indexedDB;
  globalThis.indexedDB = fakeIndexedDB();
  try { return await fn(globalThis.indexedDB); } finally { if (prev === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = prev; }
}

test('localMaster: null without storage or IndexedDB', async () => {
  assert.equal(await localMaster(null), null);
  const prev = globalThis.indexedDB;
  delete globalThis.indexedDB;
  try { assert.equal(await localMaster(fakeStorage()), null); } finally { if (prev !== undefined) globalThis.indexedDB = prev; }
});

test('localMaster: generates a 64-byte master once and returns the same one afterwards', () => withIdb(async () => {
  const storage = fakeStorage();
  const a = await localMaster(storage);
  assert.equal(a.length, 64);
  assert.equal(storage.m.size, 1);
  const parked = [...storage.m.values()][0];
  assert.ok(!parked.includes('+') && !parked.includes('/') && !parked.includes('='), 'parked blob is base64url');
  const b = await localMaster(storage);
  assert.deepEqual(b, a);
}));

test('localMaster: a corrupt parked blob is replaced with a fresh master', () => withIdb(async () => {
  const storage = fakeStorage();
  const a = await localMaster(storage);
  storage.setItem('scalvs.inf512.master', 'AAAA');
  const b = await localMaster(storage);
  assert.equal(b.length, 64);
  assert.notDeepEqual(b, a);
  assert.deepEqual(await localMaster(storage), b);
}));

test('localMaster: a storage that refuses writes yields null', () => withIdb(async () => {
  const storage = { getItem: () => null, setItem() { throw new Error('quota'); } };
  assert.equal(await localMaster(storage), null);
}));

test('sealLocal/openLocal round-trip via storage; wrong "what" or garbage opens as null', () => withIdb(async () => {
  const storage = fakeStorage();
  const sealed = await sealLocal('state', 'héllo ✓', null, storage);
  assert.ok(sealed.startsWith('SU5GN'));
  assert.equal(await openLocal('state', sealed, null, storage), 'héllo ✓');
  assert.equal(await openLocal('threads', sealed, null, storage), null);
  assert.equal(await openLocal('state', 'SU5GNnotanenvelope', null, storage), null);
  assert.equal(await openLocal('state', 'plain json', null, storage), null);
  assert.equal(await openLocal('state', null, null, storage), null);
}));

test('sealLocal returns null when no master is available (no IndexedDB)', async () => {
  const prev = globalThis.indexedDB;
  delete globalThis.indexedDB;
  try { assert.equal(await sealLocal('state', 'x', null, fakeStorage()), null); } finally { if (prev !== undefined) globalThis.indexedDB = prev; }
});
