// postQueued: the client side of the optional SQS step queue, against a stubbed fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { postQueued } = await import('../src/queue.js');
const { noteServiceFlags } = await import('../src/remote.js');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

async function withFetch(responses, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return next;
  };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}

test('returns null without fetching while the queue is off', async () => {
  await withFetch([], async (calls) => {
    assert.equal(await postQueued('k', {}), null);
    assert.equal(calls.length, 0);
  });
});

test('queue on: enqueue then tick returns the result, token only on the tick', async () => {
  noteServiceFlags({ queue: true });
  await withFetch([json({ jobId: 'j1', claim: 'c1' }), json({ status: 'done', result: { ok: 1 } })], async (calls) => {
    const out = await postQueued('step', { a: 1 }, { token: 'tok' });
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.data, { ok: 1 });
    assert.deepEqual(calls[0].body, { action: 'enqueue', kind: 'step', payload: { a: 1 } });
    assert.equal(calls[0].init.headers.authorization, undefined);
    assert.deepEqual(calls[1].body, { action: 'tick', jobId: 'j1', claim: 'c1' });
    assert.equal(calls[1].init.headers.authorization, 'Bearer tok');
  });
});

test('503 and 413 on enqueue fall back to the synchronous path', async () => {
  for (const status of [503, 413]) {
    await withFetch([json({}, status)], async () => {
      assert.equal(await postQueued('k', {}), null);
    });
  }
});

test('an enqueue error without a jobId is surfaced to the caller', async () => {
  await withFetch([json({ error: 'nope' }, 400)], async () => {
    const out = await postQueued('k', {});
    assert.equal(out.res.status, 400);
    assert.equal(out.data.error, 'nope');
  });
});

test('a failed tick reports its error, or a default message', async () => {
  await withFetch([json({ jobId: 'j', claim: 'c' }), json({ status: 'failed', error: 'boom' }, 500)], async () => {
    const out = await postQueued('k', {});
    assert.deepEqual(out.data, { error: 'boom' });
  });
  await withFetch([json({ jobId: 'j', claim: 'c' }), json({ status: 'failed' }, 500)], async () => {
    const out = await postQueued('k', {});
    assert.match(out.data.error, /queued step failed/);
  });
});

test('pending ticks are retried, and five pending ticks give up with null', async () => {
  await withFetch([json({ jobId: 'j', claim: 'c' }), json({ status: 'pending' }), json({ status: 'done', result: 7 })], async (calls) => {
    const out = await postQueued('k', {});
    assert.equal(out.data, 7);
    assert.equal(calls.length, 3);
  });
  await withFetch([json({ jobId: 'j', claim: 'c' }), ...Array.from({ length: 5 }, () => json({ status: 'pending' }))], async (calls) => {
    assert.equal(await postQueued('k', {}), null);
    assert.equal(calls.length, 6);
  });
});

test('giving up after the last pending tick does not wait another interval', async () => {
  await withFetch([json({ jobId: 'j', claim: 'c' }), ...Array.from({ length: 5 }, () => json({ status: 'pending' }))], async () => {
    const realSetTimeout = globalThis.setTimeout;
    let waits = 0;
    globalThis.setTimeout = (fn) => { waits++; return realSetTimeout(fn, 0); };
    try {
      assert.equal(await postQueued('k', {}), null);
    } finally { globalThis.setTimeout = realSetTimeout; }
    assert.equal(waits, 4, 'waits between the five ticks, none after the last');
  });
});

test('an aborted signal stops the pending wait', async () => {
  const ac = new AbortController();
  await withFetch([json({ jobId: 'j', claim: 'c' }), json({ status: 'pending' })], async () => {
    const p = postQueued('k', {}, { signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    await assert.rejects(p, { name: 'AbortError' });
  });
});

test('a JSON null enqueue or tick answer reads as empty, not a crash', async () => {
  noteServiceFlags({ queue: true });
  await withFetch([json(null, 500)], async () => {
    const out = await postQueued('k', {});
    assert.equal(out.res.status, 500);
    assert.deepEqual(out.data, {});
  });
  await withFetch([json({ jobId: 'j', claim: 'c' }), json(null, 502)], async () => {
    const out = await postQueued('k', {});
    assert.equal(out.res.status, 502);
    assert.match(out.data.error, /queued step failed/);
  });
});
