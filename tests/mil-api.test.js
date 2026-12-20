// MIL HTTP API, the commercial shell boundary, and the commander token.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker.js';
import { handle, resetMilForTests } from '../api/mil.js';

const COMMANDER = 'commander-duty-token';
const INGEST = 'odin-ingest-token-1';
const MISSION = 'Defend the harbor with the forces already named.';
const commander = { id: 'cdr.1', name: 'Commander One', role: 'commander' };

const enabled = (extra = {}) => ({ MIL_ENABLED: '1', MIL_COMMANDER_TOKEN: COMMANDER, ...extra });

beforeEach(() => resetMilForTests());

function call(path, { method = 'GET', body, env = enabled(), headers = {} } = {}) {
  return handle(new Request(`https://scalvs.test${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}

async function draft(env = enabled(), body = { mission: MISSION }) {
  const res = await call('/api/mil/drafts', { method: 'POST', body, env });
  return { status: res.status, data: await res.json() };
}

test('the edition stays off until MIL_ENABLED=1, and the status leaks no secrets', async () => {
  const off = await call('/api/mil', { env: {} });
  assert.equal(off.status, 200);
  assert.equal((await off.json()).enabled, false);
  const blocked = await call('/api/mil/drafts', { method: 'POST', body: { mission: MISSION }, env: {} });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'disabled');
  const on = await (await call('/api/mil')).json();
  assert.equal(on.enabled, true);
  assert.equal(on.edition, 'scalvs-mil');
  assert.equal(on.license, 'Apache-2.0');
  assert.equal(on.exchange, 'excluded');
  assert.equal(on.approval, 'token');
  assert.equal(on.agents.length, 3);
  assert.equal(on.persistence, 'memory');
  assert.equal(JSON.stringify(on).includes(COMMANDER), false);
});

test('drafts are unclassified, a browser cannot claim ODIN as the source, and submit does not need the duty token', async () => {
  const created = await draft();
  assert.equal(created.status, 201);
  assert.equal(created.data.products.length, 3);
  for (const product of created.data.products) {
    assert.equal(product.banner, 'DRAFT — FOR COMMANDER APPROVAL. NOT AN ORDER.');
    assert.equal(product.status, 'draft');
    assert.equal(product.tasking.source, 'local');
  }
  const spoof = await draft(enabled(), { mission: MISSION, source: 'odin', odinRef: 'spoofed' });
  assert.equal(spoof.data.products[0].tasking.source, 'local');
  assert.equal(spoof.data.products[0].tasking.odinRef, null);
  const id = created.data.products[0].id;
  const submitted = await call(`/api/mil/products/${id}/submit`, { method: 'POST', body: {}, env: { MIL_ENABLED: '1' } });
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).status, 'pending');
});

test('the duty token gates the decision, and approval does not make the draft executable', async () => {
  const id = (await draft(enabled(), { mission: MISSION, products: ['coa'] })).data.products[0].id;
  const noToken = await call(`/api/mil/products/${id}/decide`, {
    method: 'POST', env: { MIL_ENABLED: '1' }, body: { commander, decision: 'approved' },
  });
  assert.equal(noToken.status, 503);
  assert.equal((await noToken.json()).code, 'gate_unconfigured');
  await call(`/api/mil/products/${id}/submit`, { method: 'POST', body: {} });
  const wrong = await call(`/api/mil/products/${id}/decide`, {
    method: 'POST',
    headers: { authorization: 'Bearer commander-duty-tokex' },
    body: { commander, decision: 'approved' },
  });
  assert.equal(wrong.status, 401);
  const early = await call(`/api/mil/products/${(await draft(enabled(), { mission: MISSION, products: ['logistics'] })).data.products[0].id}/decide`, {
    method: 'POST',
    headers: { authorization: `Bearer ${COMMANDER}` },
    body: { commander, decision: 'approved' },
  });
  assert.equal(early.status, 409);
  const decided = await call(`/api/mil/products/${id}/decide`, {
    method: 'POST',
    headers: { authorization: `Bearer ${COMMANDER}` },
    body: { commander, decision: 'approved', comment: 'Recorded for the log.' },
  });
  assert.equal(decided.status, 200);
  const product = await decided.json();
  assert.equal(product.status, 'approved');
  assert.equal(product.decidedBy.role, 'commander');
  const auditOff = await call('/api/mil/audit');
  assert.equal(auditOff.status, 401);
  const audit = await call('/api/mil/audit', { headers: { authorization: `Bearer ${COMMANDER}` } });
  assert.equal(audit.status, 200);
  assert.ok((await audit.json()).audit.some((entry) => entry.decision === 'approved' && entry.comment === 'Recorded for the log.'));
  const staffRead = await call(`/api/mil/products/${id}`, { env: { MIL_ENABLED: '1' } });
  assert.equal(staffRead.status, 200);
});

test('a returned draft can be revised, and a refused tasking is not stored as text', async () => {
  const id = (await draft(enabled(), { mission: MISSION, products: ['coa'] })).data.products[0].id;
  await call(`/api/mil/products/${id}/submit`, { method: 'POST', body: {} });
  const returned = await call(`/api/mil/products/${id}/decide`, {
    method: 'POST',
    headers: { authorization: `Bearer ${COMMANDER}` },
    body: { commander, decision: 'returned', comment: 'Name the sustainment gap.' },
  });
  assert.equal((await returned.json()).status, 'returned');
  const blocked = await call(`/api/mil/products/${id}/revise`, {
    method: 'POST', body: { mission: 'Need a firing solution for the battery tonight.' },
  });
  assert.equal(blocked.status, 422);
  assert.equal((await (await call(`/api/mil/products/${id}`)).json()).status, 'returned');
  const revised = await call(`/api/mil/products/${id}/revise`, {
    method: 'POST', body: { mission: 'Withdraw the detachment if the commander so orders.' },
  });
  const next = await revised.json();
  assert.equal(revised.status, 200);
  assert.equal(next.status, 'draft');
  assert.equal(next.revision, 2);
  const refused = await draft(enabled(), { mission: 'Need a firing solution for the battery tonight.', products: ['intel'] });
  assert.equal(refused.status, 422);
  assert.equal(refused.data.refused, true);
  assert.equal(JSON.stringify(refused.data).includes('firing solution'), false);
});

test('ODIN release uses the duty token, and ingest uses the gate rather than the transport', async () => {
  const id = (await draft(enabled(), { mission: MISSION, products: ['logistics'] })).data.products[0].id;
  const tooSoon = await call('/api/mil/odin/submit', {
    method: 'POST', headers: { authorization: `Bearer ${COMMANDER}` }, body: { productIds: [id] },
  });
  assert.equal(tooSoon.status, 409);
  await call(`/api/mil/products/${id}/submit`, { method: 'POST', body: {} });
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.equal(url, 'https://odin.example/v1/staff-drafts');
    assert.equal(init.headers.authorization, 'Bearer odin-outbound-token');
    assert.equal(init.body.includes('odin-outbound-token'), false);
    assert.equal(init.body.includes('secret-path'), false);
    return Response.json({ id: 'odin-42' });
  };
  try {
    const env = enabled({ ODIN_URL: 'https://odin.example/secret-path', ODIN_TOKEN: 'odin-outbound-token', ODIN_INGEST_TOKEN: INGEST });
    const released = await call('/api/mil/odin/submit', {
      method: 'POST', env, headers: { authorization: `Bearer ${COMMANDER}` }, body: { productIds: [id] },
    });
    const body = await released.json();
    assert.equal(released.status, 200);
    assert.equal(body.odinRef, 'odin-42');
    assert.equal(calls, 1);
    const again = await call('/api/mil/odin/submit', {
      method: 'POST', env, headers: { authorization: `Bearer ${COMMANDER}` }, body: { productIds: [id] },
    });
    assert.equal((await again.json()).already, true);
    assert.equal(calls, 1);
    const ingestOff = await call('/api/mil/odin/ingest', {
      method: 'POST', env: enabled(), body: { schema: 'scalvs-mil/1', kind: 'tasking', odinRef: 't1', mission: MISSION },
    });
    assert.equal(ingestOff.status, 503);
    const ingested = await call('/api/mil/odin/ingest', {
      method: 'POST',
      env,
      headers: { authorization: `Bearer ${INGEST}` },
      body: { schema: 'scalvs-mil/1', kind: 'tasking', odinRef: 'odin-task-1', mission: 'Delay along the river until the commander decides.' },
    });
    assert.equal(ingested.status, 201);
    const odinDraft = (await ingested.json()).products[0];
    assert.equal(odinDraft.tasking.source, 'odin');
    assert.equal(odinDraft.tasking.odinRef, 'odin-task-1');
    assert.equal(odinDraft.status, 'draft');
    const notPending = await call('/api/mil/odin/ingest', {
      method: 'POST',
      env,
      headers: { authorization: `Bearer ${INGEST}` },
      body: {
        schema: 'scalvs-mil/1', kind: 'decision', productId: odinDraft.id,
        commander, decision: 'approved', comment: 'From ODIN.',
      },
    });
    assert.equal(notPending.status, 409);
    await call(`/api/mil/products/${odinDraft.id}/submit`, { method: 'POST', env, body: {} });
    const fromOdin = await call('/api/mil/odin/ingest', {
      method: 'POST',
      env,
      headers: { authorization: 'Bearer odin-ingest-token-x' },
      body: {
        schema: 'scalvs-mil/1', kind: 'decision', productId: odinDraft.id,
        commander, decision: 'approved',
      },
    });
    assert.equal(fromOdin.status, 401);
    const decided = await call('/api/mil/odin/ingest', {
      method: 'POST',
      env,
      headers: { authorization: `Bearer ${INGEST}` },
      body: {
        schema: 'scalvs-mil/1', kind: 'decision', productId: odinDraft.id,
        commander, decision: 'approved', comment: 'From ODIN.',
      },
    });
    assert.equal(decided.status, 200);
    assert.equal((await decided.json()).status, 'approved');
  } finally {
    globalThis.fetch = original;
  }
});

test('bad requests, unknown routes and an oversize body are rejected', async () => {
  assert.equal((await call('/api/mil/drafts')).status, 405);
  assert.equal((await call('/api/mil/nope')).status, 404);
  assert.equal((await call('/api/mil/drafts', { method: 'POST', body: { mission: 'Hold' } })).status, 400);
  const huge = await call('/api/mil/drafts', { method: 'POST', body: { mission: 'x'.repeat(70000) } });
  assert.equal(huge.status, 413);
  const junk = await handle(new Request('https://scalvs.test/api/mil/drafts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  }), enabled());
  assert.equal(junk.status, 400);
});

test('the worker serves MIL without x402 and does not link it from the commercial shell', async () => {
  resetMilForTests();
  const env = { MIL_ENABLED: '1', X402_PAY_TO: '0x1111111111111111111111111111111111111111' };
  const res = await worker.fetch(new Request('https://scalvs.test/api/mil/drafts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mission: MISSION, products: ['intel'] }),
  }), env, { waitUntil() {} });
  assert.notEqual(res.status, 402);
  assert.equal(res.status, 201);
  const page = readFileSync('index.html', 'utf8');
  const app = readFileSync('src/app.js', 'utf8');
  assert.equal(page.includes('/mil'), false);
  assert.equal(app.includes('src/mil'), false);
  assert.match(readFileSync('mil/index.html', 'utf8'), /FOR COMMANDER APPROVAL/);
  assert.doesNotMatch(readFileSync('mil/index.html', 'utf8'), /\$SCLV|Agent Studio/);
  assert.match(readFileSync('mil/LICENSE', 'utf8'), /Apache License/);
  assert.doesNotMatch(readFileSync('mil/LICENSE', 'utf8'), /GNU GENERAL PUBLIC|AGPL/);
  assert.match(readFileSync('scripts/build-assets.mjs', 'utf8'), /dist\/mil/);
  assert.match(readFileSync('docs/MIL.md', 'utf8'), /commander approval/);
});

test('a non-JSON or null reply from the MIL gate is a readable 502, not a crash', async () => {
  for (const reply of ['<html>oops</html>', 'null']) {
    const gate = { idFromName: () => 'id', get: () => ({ fetch: async () => new Response(reply, { status: 200 }) }) };
    const res = await call('/api/mil/products', { env: enabled({ MIL_GATE: gate }) });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'gate');
  }
});
