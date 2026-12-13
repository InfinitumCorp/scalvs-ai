// x402: AI agents pay per API request; people on scalvs.app stay free; inert without X402_PAY_TO.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';
import { x402FromEnv, usdToAtomic, isPersonRequest, withX402, facilitatorUrl, USDC_BASE, BASE_MAINNET, DEFAULT_FACILITATOR } from '../api/_x402.js';

const WALLET = '0x1111111111111111111111111111111111111111';
const ON = { X402_PAY_TO: WALLET };
const decode = (h) => JSON.parse(Buffer.from(h, 'base64').toString('utf8'));
const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
const ok = () => new Response(JSON.stringify({ done: true }), { status: 200, headers: { 'content-type': 'application/json' } });
const agent = (headers = {}) => new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
const facilitator = (verify, settle, calls = []) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
  return new Response(JSON.stringify(url.endsWith('/verify') ? verify : settle), { status: 200 });
};

test('off without a valid X402_PAY_TO, with X402=off, or with a bad price', () => {
  assert.equal(x402FromEnv({}), null);
  assert.equal(x402FromEnv({ X402_PAY_TO: 'not-a-wallet' }), null);
  assert.equal(x402FromEnv({ ...ON, X402: 'off' }), null);
  assert.equal(x402FromEnv({ ...ON, X402: 'OFF' }), null);
  assert.equal(x402FromEnv({ ...ON, X402_PRICE_USD: '0' }), null);
  assert.equal(x402FromEnv({ ...ON, X402_PRICE_USD: 'abc' }), null);
});

test('defaults: $0.001 in USDC on Base mainnet via the x402.org facilitator', () => {
  const c = x402FromEnv(ON);
  assert.equal(c.amount, '1000');
  assert.equal(c.network, BASE_MAINNET);
  assert.equal(c.asset, USDC_BASE);
  assert.equal(c.payTo, WALLET);
  assert.equal(c.facilitator, DEFAULT_FACILITATOR);
  assert.equal(usdToAtomic('0.01'), '10000');
  assert.equal(usdToAtomic('0.0000001'), null);
});

test('browser, desktop and phone requests count as people; bare scripts do not', () => {
  assert.equal(isPersonRequest(agent({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })), true);
  assert.equal(isPersonRequest(agent({ 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' })), true);
  assert.equal(isPersonRequest(agent({ origin: 'https://scalvs.app' })), true);
  assert.equal(isPersonRequest(agent()), false);
  assert.equal(isPersonRequest(agent({ 'sec-fetch-site': 'cross-site' })), false);
  assert.equal(isPersonRequest(agent({ origin: 'https://evil.example' })), false);
});

test('inert without a wallet: agents pass straight through, no facilitator call', async () => {
  let called = false;
  const res = await withX402(agent(), {}, ok, { fetch: async () => { called = true; } });
  assert.equal(res.status, 200);
  assert.equal(called, false);
});

test('people are never charged even when x402 is on', async () => {
  let called = false;
  const res = await withX402(agent({ 'sec-fetch-site': 'same-origin' }), ON, ok, { fetch: async () => { called = true; } });
  assert.equal(res.status, 200);
  assert.equal(called, false);
});

test('an agent without payment gets 402 with a PAYMENT-REQUIRED header (x402 v2) and nothing runs', async () => {
  let ran = false;
  const res = await withX402(agent(), ON, () => { ran = true; return ok(); });
  assert.equal(res.status, 402);
  assert.equal(ran, false);
  const req = decode(res.headers.get('PAYMENT-REQUIRED'));
  assert.equal(req.x402Version, 2);
  assert.equal(req.accepts.length, 1);
  assert.deepEqual(
    { scheme: req.accepts[0].scheme, network: req.accepts[0].network, amount: req.accepts[0].amount, asset: req.accepts[0].asset, payTo: req.accepts[0].payTo },
    { scheme: 'exact', network: 'eip155:8453', amount: '1000', asset: USDC_BASE, payTo: WALLET },
  );
  assert.deepEqual(await res.json(), req);
  assert.match(res.headers.get('access-control-expose-headers'), /PAYMENT-REQUIRED/);
});

test('a valid payment is verified, the call runs, then it is settled and PAYMENT-RESPONSE returned', async () => {
  const calls = [];
  const settle = { success: true, transaction: '0xabc', network: 'eip155:8453', payer: '0x2222222222222222222222222222222222222222' };
  const payload = { x402Version: 2, accepted: { scheme: 'exact' }, payload: { signature: '0xsig' } };
  const res = await withX402(agent({ 'PAYMENT-SIGNATURE': encode(payload) }), { ...ON, X402_FACILITATOR_API_KEY: 'k' }, ok, { fetch: facilitator({ isValid: true }, settle, calls) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { done: true });
  assert.deepEqual(decode(res.headers.get('PAYMENT-RESPONSE')), settle);
  assert.deepEqual(calls.map((c) => c.url), [`${DEFAULT_FACILITATOR}/verify`, `${DEFAULT_FACILITATOR}/settle`]);
  assert.deepEqual(calls[0].body.paymentPayload, payload);
  assert.equal(calls[0].body.paymentRequirements.payTo, WALLET);
  assert.equal(calls[0].headers.authorization, 'Bearer k');
});

test('invalid, unreadable or unverifiable payments get 402 and the call never runs', async () => {
  let ran = false;
  const run = () => { ran = true; return ok(); };
  const bad = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({}) }), ON, run, { fetch: facilitator({ isValid: false, invalidReason: 'insufficient_funds' }, {}) });
  assert.equal(bad.status, 402);
  assert.equal(decode(bad.headers.get('PAYMENT-REQUIRED')).error, 'insufficient_funds');
  const junk = await withX402(agent({ 'PAYMENT-SIGNATURE': '%%%' }), ON, run, { fetch: facilitator({ isValid: true }, {}) });
  assert.equal(junk.status, 402);
  const down = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({}) }), ON, run, { fetch: async () => new Response('', { status: 503 }) });
  assert.equal(down.status, 402);
  assert.equal(decode(down.headers.get('PAYMENT-REQUIRED')).error, 'facilitator_unavailable');
  assert.equal(ran, false);
});

test('failed calls are not settled', async () => {
  const calls = [];
  const res = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({}) }), ON, () => new Response('nope', { status: 500 }), { fetch: facilitator({ isValid: true }, { success: true }, calls) });
  assert.equal(res.status, 500);
  assert.deepEqual(calls.map((c) => c.url.split('/').pop()), ['verify']);
});

test('the legacy X-PAYMENT header is accepted too', async () => {
  const res = await withX402(agent({ 'X-PAYMENT': encode({}) }), ON, ok, { fetch: facilitator({ isValid: true }, { success: true }) });
  assert.equal(res.status, 200);
});

test('worker: agents are asked to pay on /api/*; the site, people and x402-off are unchanged', async () => {
  const env = (extra = {}) => ({ AI: { run: async () => ({ image: 'aGVsbG8=' }) }, ASSETS: { fetch: () => new Response('<html>site</html>') }, ...extra });
  const imagine = (headers = {}) => new Request('https://scalvs.app/api/imagine', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ prompt: 'a lighthouse' }) });
  const ctx = { waitUntil() {} };
  const paid = await worker.fetch(imagine(), env(ON), ctx);
  assert.equal(paid.status, 402);
  assert.equal(paid.headers.get('x-content-type-options'), 'nosniff');
  const person = await worker.fetch(imagine({ 'sec-fetch-site': 'same-origin' }), env(ON), ctx);
  assert.notEqual(person.status, 402);
  const off = await worker.fetch(imagine(), env({ ...ON, X402: 'off' }), ctx);
  assert.notEqual(off.status, 402);
  const unset = await worker.fetch(imagine(), env(), ctx);
  assert.notEqual(unset.status, 402);
  const page = await worker.fetch(new Request('https://scalvs.app/'), env(ON), ctx);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), '<html>site</html>');
});

test('one signed payment runs one call: parallel replays are refused, a failed call frees it', async () => {
  const m = new Map();
  const env = { ...ON, CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } } };
  const sig = encode({ x402Version: 2, payload: { signature: '0xreplay', nonce: String(Math.random()) } });
  let runs = 0;
  let open;
  const gate = new Promise((r) => { open = r; });
  const run = async () => { runs++; await gate; return ok(); };
  const fac = facilitator({ isValid: true }, { success: true, transaction: '0x1' });
  const all = Array.from({ length: 4 }, () => withX402(agent({ 'PAYMENT-SIGNATURE': sig }), env, run, { fetch: fac }));
  await new Promise((r) => setTimeout(r, 20));
  open();
  const res = await Promise.all(all);
  assert.equal(runs, 1);
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 402, 402, 402]);
  assert.equal(decode(res.find((r) => r.status === 402).headers.get('PAYMENT-REQUIRED')).error, 'payment_already_used');
  // Another isolate later: the KV marker still refuses it.
  assert.equal((await withX402(agent({ 'PAYMENT-SIGNATURE': sig }), env, ok, { fetch: fac })).status, 402);

  const sig2 = encode({ x402Version: 2, payload: { signature: '0xretry', nonce: String(Math.random()) } });
  assert.equal((await withX402(agent({ 'PAYMENT-SIGNATURE': sig2 }), env, () => new Response('x', { status: 500 }), { fetch: fac })).status, 500);
  assert.equal((await withX402(agent({ 'PAYMENT-SIGNATURE': sig2 }), env, ok, { fetch: fac })).status, 200, 'a failed call does not use up the payment');
});

test('facilitator calls carry a timeout', async () => {
  let signal;
  await withX402(agent({ 'PAYMENT-SIGNATURE': encode({ n: Math.random() }) }), ON, ok, { fetch: async (url, init) => { signal = init.signal; return new Response(JSON.stringify({ isValid: false }), { status: 200 }); } });
  assert.ok(signal instanceof AbortSignal);
});

test('an unexpected handler error is a JSON 500 with security headers, and its detail stays in the log', async () => {
  const broken = { get: async () => { throw new Error('kv exploded: secret-detail'); }, put: async () => {}, delete: async () => {} };
  const env = { CONNECT: broken, ASSETS: { fetch: () => new Response('') } };
  const logged = [];
  const realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const res = await worker.fetch(new Request('https://scalvs.app/api/automations', { headers: { cookie: `scalvs_sid=${'a'.repeat(43)}` } }), env, { waitUntil() {} });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.ok(!JSON.stringify(body).includes('secret-detail'));
    assert.ok(logged.some((l) => l.includes('kv exploded')));
  } finally { console.error = realError; }
});

test('the same signed authorization re-encoded is still one payment', async () => {
  const authorization = { from: '0xAbC0000000000000000000000000000000000001', nonce: '0xFEED' };
  const a = { x402Version: 2, payload: { signature: '0xsig', authorization } };
  const b = { payload: { authorization: { nonce: '0xfeed', from: authorization.from.toLowerCase() }, signature: '0xsig' }, x402Version: 2, extra: ' ' };
  let release;
  const running = new Promise((r) => { release = r; });
  let runs = 0;
  const send = (payload) => withX402(agent({ 'PAYMENT-SIGNATURE': encode(payload) }), ON, async () => { runs++; await running; return ok(); }, { fetch: facilitator({ isValid: true }, { success: true }) });
  const first = send(a);
  await new Promise((r) => setTimeout(r, 20));
  const second = await send(b);
  release();
  assert.equal((await first).status, 200);
  assert.equal(second.status, 402);
  assert.equal(runs, 1);
});

test('a streamed answer is settled only when it finishes without an error', async () => {
  const sse = (...events) => () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const pay = async (nonce, run) => {
    const calls = [];
    const header = encode({ payload: { authorization: { from: '0x1', nonce } } });
    const res = await withX402(agent({ 'PAYMENT-SIGNATURE': header }), ON, run, { fetch: facilitator({ isValid: true }, { success: true }, calls) });
    return { res, settled: calls.some((c) => c.url.endsWith('/settle')), text: await res.text() };
  };
  const good = await pay('s1', sse({ type: 'text', text: 'hi' }, { type: 'done' }));
  assert.equal(good.settled, true);
  assert.match(good.text, /"hi"/);
  assert.ok(good.res.headers.get('PAYMENT-RESPONSE'));
  const failed = await pay('s2', sse({ type: 'text', text: 'h' }, { type: 'error', error: 'model failed' }));
  assert.equal(failed.settled, false);
  assert.match(failed.text, /model failed/);
  assert.equal((await pay('s3', sse({ type: 'text', text: 'cut off' }))).settled, false);
  // A failed run didn't use the payment up.
  assert.equal((await pay('s2', sse({ type: 'done' }))).settled, true);
});

test('the facilitator must be https (http only to localhost); an unusable URL keeps x402 off', () => {
  assert.equal(facilitatorUrl(undefined), DEFAULT_FACILITATOR);
  assert.equal(facilitatorUrl('https://f.example/x402/'), 'https://f.example/x402');
  assert.equal(facilitatorUrl('http://localhost:4021'), 'http://localhost:4021');
  assert.equal(facilitatorUrl('http://127.0.0.1:4021/'), 'http://127.0.0.1:4021');
  for (const bad of ['http://f.example', 'ftp://f.example', 'not a url', 'https://u:p@f.example', 'https://f.example/?k=1', 'https://f.example/#x', 'javascript:alert(1)']) {
    assert.equal(facilitatorUrl(bad), null, bad);
  }
  assert.equal(x402FromEnv({ ...ON, X402_FACILITATOR_URL: 'http://f.example' }), null);
  assert.equal(x402FromEnv({ ...ON, X402_FACILITATOR_URL: 'https://f.example/' }).facilitator, 'https://f.example');
});

test('only a literal true from the facilitator counts as verified or settled', async () => {
  for (const isValid of ['false', 'true', 1, {}, null]) {
    let ran = false;
    const res = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({ n: String(isValid) }) }), ON, () => { ran = true; return ok(); }, { fetch: facilitator({ isValid }, { success: true }) });
    assert.equal(res.status, 402, `isValid ${JSON.stringify(isValid)}`);
    assert.equal(decode(res.headers.get('PAYMENT-REQUIRED')).error, 'payment_invalid');
    assert.equal(ran, false);
  }
  const unsettled = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({ n: 'settle' }) }), ON, ok, { fetch: facilitator({ isValid: true }, { success: 'true' }) });
  assert.equal(unsettled.status, 402);
  assert.equal(decode(unsettled.headers.get('PAYMENT-REQUIRED')).error, 'settlement_failed');
  assert.equal(unsettled.headers.get('PAYMENT-RESPONSE'), null);
});

test('facilitator reasons are passed on only as short codes', async () => {
  const reason = async (verify, settle, n) => {
    const res = await withX402(agent({ 'PAYMENT-SIGNATURE': encode({ n }) }), ON, ok, { fetch: facilitator(verify, settle) });
    return decode(res.headers.get('PAYMENT-REQUIRED')).error;
  };
  assert.equal(await reason({ isValid: false, invalidReason: 'invalid_exact_evm_payload_signature' }, {}, 'a'), 'invalid_exact_evm_payload_signature');
  assert.equal(await reason({ isValid: false, invalidReason: '<script>alert(1)</script>' }, {}, 'b'), 'payment_invalid');
  assert.equal(await reason({ isValid: false, invalidReason: 'x'.repeat(65) }, {}, 'c'), 'payment_invalid');
  assert.equal(await reason({ isValid: false, invalidReason: { nested: true } }, {}, 'd'), 'payment_invalid');
  assert.equal(await reason({ isValid: true }, { success: false, errorReason: 'insufficient_funds' }, 'e'), 'insufficient_funds');
  assert.equal(await reason({ isValid: true }, { success: false, errorReason: 'line\nbreak' }, 'f'), 'settlement_failed');
});

test('a payload that is not a JSON object is refused without a facilitator call', async () => {
  for (const value of [null, 42, 'text', [1, 2]]) {
    const calls = [];
    const res = await withX402(agent({ 'PAYMENT-SIGNATURE': encode(value) }), ON, ok, { fetch: facilitator({ isValid: true }, { success: true }, calls) });
    assert.equal(res.status, 402);
    assert.equal(decode(res.headers.get('PAYMENT-REQUIRED')).error, 'invalid_payment_signature');
    assert.equal(calls.length, 0);
  }
});
