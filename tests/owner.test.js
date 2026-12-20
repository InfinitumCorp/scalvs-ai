import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerOf, useCidVerifier } from '../api/_owner.js';
import { actFor, actingFor } from '../api/_internal.js';
import { asText } from '../api/_text.js';

const req = (headers = {}) => new Request('https://scalvs.ai/api/x', { headers });

test('actFor marks only the given Request object; outside headers cannot claim it', () => {
  const r = req({ 'x-acting-for': 'cid:evil' });
  assert.equal(actingFor(r), null);
  assert.equal(actFor(r, 'cid:abc'), r);
  assert.equal(actingFor(r), 'cid:abc');
  assert.equal(actingFor(req()), null);
});

test('actFor ignores empty or non-string owners', () => {
  const r = req();
  actFor(r, '');
  actFor(r, 42);
  assert.equal(actingFor(r), null);
});

test('ownerOf: internal requests act for their owner and skip token checks', async () => {
  useCidVerifier(async () => { throw new Error('should not verify'); });
  const r = actFor(req({ authorization: 'Bearer nope' }), 'cid:u1');
  assert.deepEqual(await ownerOf(r, {}), { owner: 'cid:u1', sid: null, cid: 'u1' });
});

test('ownerOf: no bearer falls back to the session id', async () => {
  useCidVerifier(async () => { throw new Error('should not verify'); });
  assert.deepEqual(await ownerOf(req(), {}, 'sess'), { owner: 'sess', sid: 'sess', cid: null });
  assert.deepEqual(await ownerOf(req({ authorization: 'Basic abc' }), {}, 'sess'), { owner: 'sess', sid: 'sess', cid: null });
  assert.deepEqual(await ownerOf(req({ authorization: 'Bearer ' }), {}, 'sess'), { owner: 'sess', sid: 'sess', cid: null });
});

test('ownerOf: a valid bearer token yields cid:<cid>; a bad one yields null owner, not the cookie', async () => {
  let seen;
  useCidVerifier(async (t) => { seen = t; return t === 'good' ? 'u9' : null; });
  assert.deepEqual(await ownerOf(req({ authorization: 'bearer   good ' }), {}, 'sess'), { owner: 'cid:u9', sid: 'sess', cid: 'u9' });
  assert.equal(seen, 'good');
  assert.deepEqual(await ownerOf(req({ authorization: 'Bearer bad' }), {}, 'sess'), { owner: null, sid: 'sess', cid: null });
  useCidVerifier(async () => { throw new Error('boom'); });
  assert.equal((await ownerOf(req({ authorization: 'Bearer x' }), {}, 'sess')).owner, null);
});

test('asText keeps strings, numbers, booleans; everything else is empty', () => {
  assert.equal(asText('a'), 'a');
  assert.equal(asText(0), '0');
  assert.equal(asText(false), 'false');
  for (const v of [null, undefined, {}, [], { toString: 1 }, Symbol('s')]) assert.equal(asText(v), '');
});
