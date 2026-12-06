import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REVENUE_URL, REVENUE_PLAN, BillingError, validEmail, planFromEntitlements,
  returnUrl, startUpgrade, openPortal, syncPlan, readReturn,
} from '../src/billing.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  return { fn, calls };
}

test('validEmail', () => {
  assert.equal(validEmail('a@b.co'), true);
  assert.equal(validEmail('  a@b.co  '), true);
  assert.equal(validEmail('a@b'), false);
  assert.equal(validEmail('a b@c.d'), false);
  assert.equal(validEmail(null), false);
});

test('planFromEntitlements maps revenue plans and falls back to free when unpaid', () => {
  const ent = (plan, status) => ({ products: [{ product: 'scalvs', plan, status }] });
  assert.equal(planFromEntitlements(null), 'free');
  assert.equal(planFromEntitlements({ products: [{ product: 'other', plan: 'scalvs_pro', status: 'active' }] }), 'free');
  assert.equal(planFromEntitlements(ent('scalvs_pro', 'active')), 'pro');
  assert.equal(planFromEntitlements(ent('scalvs_team', 'trialing')), 'business');
  assert.equal(planFromEntitlements(ent('scalvs_pro', 'past_due')), 'pro');
  assert.equal(planFromEntitlements(ent('scalvs_pro', 'canceled')), 'free');
  assert.equal(planFromEntitlements(ent('scalvs_free', 'canceled')), 'free');
  assert.equal(planFromEntitlements(ent('scalvs_private', 'active')), 'government');
  assert.equal(planFromEntitlements(ent('mystery', 'active')), 'free');
});

test('readReturn and returnUrl', () => {
  assert.equal(readReturn('?billing=success'), 'success');
  assert.equal(readReturn('?billing=cancelled'), 'cancelled');
  assert.equal(readReturn('?billing=evil'), null);
  assert.equal(readReturn(''), null);
  assert.equal(returnUrl('https://scalvs.ai'), 'https://scalvs.ai/');
});

test('startUpgrade creates an org on first use, then checks out', async () => {
  const { fn, calls } = recorder([json({ orgId: 'o1', apiKey: 'k1' }), json({ url: 'https://stripe/x' })]);
  const out = await startUpgrade({ billing: null, planId: 'business', email: ' me@x.io ', origin: 'https://scalvs.ai', fetch: fn });
  assert.deepEqual(out, { billing: { orgId: 'o1', apiKey: 'k1', email: 'me@x.io' }, url: 'https://stripe/x' });
  assert.equal(calls[0].url, `${REVENUE_URL}/v1/signup`);
  assert.equal(calls[0].body.kind, 'business');
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[1].init.headers.authorization, 'Bearer k1');
  assert.deepEqual(calls[1].body, { planId: REVENUE_PLAN.business, returnUrl: 'https://scalvs.ai/' });
});

test('startUpgrade reuses an existing billing key and rejects bad input', async () => {
  const { fn, calls } = recorder([json({ url: 'u' })]);
  await startUpgrade({ billing: { apiKey: 'k' }, planId: 'pro', origin: 'https://a', fetch: fn });
  assert.equal(calls.length, 1);
  await assert.rejects(startUpgrade({ billing: null, planId: 'government', origin: 'o', fetch: fn }), (e) => e.code === 'contact_sales' && e.status === 400);
  await assert.rejects(startUpgrade({ billing: null, planId: 'pro', email: 'nope', origin: 'o', fetch: fn }), (e) => e.code === 'email_required');
});

test('errors: network failure and API error bodies', async () => {
  const net = recorder([new Error('down')]);
  await assert.rejects(syncPlan({ billing: { apiKey: 'k' }, fetch: net.fn }), (e) => e instanceof BillingError && e.code === 'network' && e.status === 0);
  const api = recorder([json({ error: { code: 'bad_key', message: 'nope' } }, 401)]);
  await assert.rejects(syncPlan({ billing: { apiKey: 'k' }, fetch: api.fn }), (e) => e.status === 401 && e.code === 'bad_key' && e.message === 'nope');
  const raw = recorder([new Response('oops', { status: 500 })]);
  await assert.rejects(syncPlan({ billing: { apiKey: 'k' }, fetch: raw.fn }), (e) => e.code === 'http_error');
});

test('syncPlan and openPortal', async () => {
  assert.equal(await syncPlan({ billing: null }), 'free');
  const s = recorder([json({ products: [{ product: 'scalvs', plan: 'scalvs_pro', status: 'active' }] })]);
  assert.equal(await syncPlan({ billing: { apiKey: 'k' }, fetch: s.fn }), 'pro');
  await assert.rejects(openPortal({ billing: null, origin: 'o' }), (e) => e.code === 'no_account');
  const p = recorder([json({ url: 'https://portal' })]);
  assert.equal(await openPortal({ billing: { apiKey: 'k' }, origin: 'https://a', fetch: p.fn }), 'https://portal');
});
