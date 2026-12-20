// tab-locks against a fake navigator.locks, so these run on Node versions without Web Locks too.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { holdLock, releaseLock, withLock, claimedLocks, runLock, forecastLock } = await import('../src/tab-locks.js');

function fakeLocks() {
  const heldNames = new Set();
  const calls = [];
  return {
    heldNames,
    calls,
    request(name, cb) {
      calls.push(name);
      heldNames.add(name);
      return Promise.resolve(cb({ name })).finally(() => heldNames.delete(name));
    },
    async query() { return { held: [...heldNames].map((name) => ({ name })), pending: [{ name: 'queued' }, { name: [...heldNames][0] ?? 'queued' }] }; },
  };
}

async function withFake(fn) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const locks = fakeLocks();
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true, writable: true });
  try { await fn(locks); } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator;
  }
}

test('lock names are namespaced per kind', () => {
  assert.equal(runLock('a'), 'scalvs-run:a');
  assert.equal(forecastLock('a'), 'scalvs-forecast:a');
});

test('holdLock requests once per name and releaseLock frees it for a later hold', async () => {
  await withFake(async (locks) => {
    holdLock('x');
    holdLock('x'); // already held by this tab: no second request
    assert.deepEqual(locks.calls, ['x']);
    assert.ok(locks.heldNames.has('x'));
    releaseLock('x');
    await new Promise((r) => setImmediate(r));
    assert.ok(!locks.heldNames.has('x'));
    releaseLock('x'); // releasing twice is harmless
    holdLock('x');
    assert.deepEqual(locks.calls, ['x', 'x']);
    releaseLock('x');
    await new Promise((r) => setImmediate(r));
  });
});

test('withLock runs work under the lock; claimedLocks merges held and pending names', async () => {
  await withFake(async (locks) => {
    const out = await withLock('w', async () => {
      assert.ok(locks.heldNames.has('w'));
      return (await claimedLocks());
    });
    assert.deepEqual([...out].sort(), ['queued', 'w']);
  });
});

test('without Web Locks every tab assumes it is alone', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  try {
    holdLock('y'); releaseLock('y');
    assert.equal(await withLock('y', () => 42), 42);
    assert.equal((await claimedLocks()).size, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator;
  }
});
