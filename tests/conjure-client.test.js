// Direct tests for the vendored Conjure client (api/_conjure-client.js). The file itself is a
// copy of InfinitumCorp/Conjure client/conjure.mjs and is not edited here; these tests pin the
// behaviour scalvs-ai relies on so a re-sync that changes it shows up as a red test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  ConjureApiError, parseConjureMention, hasConjureMention, formatForecast, createConjure,
  createConjureRoutes, toWebRequest, conjureFromEnv, conjureRoutesFromEnv,
} from '../api/_conjure-client.js';

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const { status = 200, body = {} } = (await handler(url, init, calls.length)) || {};
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  impl.calls = calls;
  return impl;
}

const doneReport = {
  id: 'p1', status: 'done', question: 'Will it ship?', agents: 12, rounds: 3, round: 3,
  poles: { for: 'it ships' },
  report: { outcome: 'Likely ships', probability: 0.734, confidence: 'medium', drivers: ['a', 'b', 'c', 'd'], signals: ['x'] },
};

test('parseConjureMention: question after, before, and none', () => {
  assert.deepEqual(parseConjureMention('Notes here. @conjure: will we close Acme?'), { question: 'will we close Acme?', context: 'Notes here.' });
  assert.deepEqual(parseConjureMention('Will we close Acme by March? @conjure'), { question: 'Will we close Acme by March?', context: '' });
  assert.deepEqual(parseConjureMention('@conjure'), { question: '', context: '' });
  assert.equal(parseConjureMention('hi there'), null);
  assert.equal(parseConjureMention(42), null);
});

test('parseConjureMention ignores emails, longer handles and domains', () => {
  assert.equal(parseConjureMention('mail a@conjure.com today'), null);
  assert.equal(parseConjureMention('ping @conjured please'), null);
  assert.equal(parseConjureMention('see @conjure-bot'), null);
  assert.equal(parseConjureMention('visit @conjure.io'), null);
  assert.ok(hasConjureMention('@CONJURE will it rain?'));
  assert.equal(hasConjureMention('nothing'), false);
});

test('parseConjureMention caps question length and collapses whitespace', () => {
  const m = parseConjureMention(`@conjure ${'word   '.repeat(200)}`);
  assert.equal(m.question.length, 500);
  assert.ok(!/\s{2}/.test(m.question));
});

test('formatForecast: done, failed and in-progress', () => {
  const text = formatForecast(doneReport);
  assert.match(text, /Conjure™ forecast: Likely ships/);
  assert.match(text, /73% likely that it ships \(medium confidence, 12 agents over 3 rounds\)/);
  assert.match(text, /Drivers: a; b; c\./);
  assert.match(text, /Watch: x\./);
  assert.match(formatForecast({ status: 'failed', error: 'boom' }), /couldn't finish this forecast: boom/);
  assert.match(formatForecast({ status: 'running', question: 'Q', round: 1, rounds: 3 }), /forecasting "Q" \(round 1 of 3\)/);
  assert.match(formatForecast(null), /round 0 of \?/);
});

test('createConjure requires url and key', () => {
  assert.throws(() => createConjure({ key: 'k' }), /url is required/);
  assert.throws(() => createConjure({ url: 'https://c.example' }), /key is required/);
});

test('client sends bearer key, JSON body, encoded ids, and trims trailing slashes', async () => {
  const f = fakeFetch(() => ({ body: { ok: true } }));
  const c = createConjure({ url: 'https://c.example///', key: 'k1', fetch: f });
  await c.start({ question: 'Q', user: 'u' });
  await c.get('a/b');
  await c.cancel('p 1');
  assert.equal(f.calls[0].url, 'https://c.example/v1/predictions');
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer k1');
  assert.equal(f.calls[0].init.headers['content-type'], 'application/json');
  assert.equal(f.calls[0].body.question, 'Q');
  assert.equal(f.calls[1].url, 'https://c.example/v1/predictions/a%2Fb');
  assert.equal(f.calls[1].init.headers['content-type'], undefined);
  assert.equal(f.calls[2].url, 'https://c.example/v1/predictions/p%201/cancel');
});

test('client errors become ConjureApiError with status and parsed body', async () => {
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ status: 429, body: { error: 'slow down' } })) });
  await assert.rejects(c.health(), (e) => e instanceof ConjureApiError && e.status === 429 && e.message === 'slow down');
  const c2 = createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ status: 500, body: 'not json' })) });
  await assert.rejects(c2.list(), (e) => e.status === 500 && e.body.error === 'not json');
});

test('wait polls until done and reports each new state once', async () => {
  const states = [
    { id: 'p1', status: 'running', round: 1 },
    { id: 'p1', status: 'running', round: 1 },
    { id: 'p1', status: 'running', round: 2 },
    doneReport,
  ];
  const f = fakeFetch((_u, _i, n) => ({ body: states[Math.min(n - 1, states.length - 1)] }));
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: f, pollMs: 1 });
  const seen = [];
  const out = await c.wait('p1', { onProgress: (p) => seen.push(`${p.status}:${p.round}`) });
  assert.equal(out.status, 'done');
  assert.deepEqual(seen, ['running:1', 'running:2', 'done:3']);
  assert.equal(f.calls.length, 4);
});

test('wait times out with a 504 ConjureApiError', async () => {
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ body: { status: 'running', round: 0 } })), pollMs: 1 });
  await assert.rejects(c.wait('p1', { timeoutMs: 5 }), (e) => e instanceof ConjureApiError && e.status === 504);
});

test('wait stops when the signal aborts during the poll sleep', async () => {
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ body: { status: 'running', round: 0 } })), pollMs: 10_000 });
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error('stop')), 10);
  await assert.rejects(c.wait('p1', { signal: ac.signal }), /stop/);
});

test('handleMention: no mention, empty question, and wait:false start', async () => {
  const f = fakeFetch(() => ({ body: { id: 'p9', status: 'queued', question: 'will it ship?', round: 0, rounds: 3 } }));
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: f });
  assert.equal(await c.handleMention('no mention here'), null);
  const empty = await c.handleMention('@conjure');
  assert.equal(empty.prediction, null);
  assert.match(empty.text, /Ask Conjure™ a question/);
  assert.equal(f.calls.length, 0);
  const out = await c.handleMention('Deal notes @conjure will it ship?', { context: 'extra', user: 'u1', wait: false });
  assert.equal(out.prediction.id, 'p9');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.context, 'Deal notes\n\nextra');
  assert.equal(f.calls[0].body.user, 'u1');
});

function routesWith(conjure, opts = {}) {
  return createConjureRoutes({ conjure, secret: 's3cret', ...opts });
}
const post = (body, type = 'application/json') => new Request('https://app.example/api/conjure', {
  method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('routes: secret required, foreign paths pass through, sign-in and connection gates', async () => {
  assert.throws(() => createConjureRoutes({}), /secret is required/);
  const h = routesWith(null);
  assert.equal(await h(new Request('https://app.example/api/other')), null);
  assert.equal(await h(new Request('https://app.example/api/conjurex')), null);
  assert.equal((await h(post({ text: '@conjure q' }))).status, 401);
  assert.equal((await h(post({ text: '@conjure q' }), { user: 'u1' })).status, 503);
});

test('routes: POST validates content type and text', async () => {
  const c = createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ body: { id: 'p1', status: 'queued' } })) });
  const h = routesWith(c);
  assert.equal((await h(post('x', 'text/plain'), { user: 'u1' })).status, 415);
  assert.equal((await h(post('{bad'), { user: 'u1' })).status, 400);
  assert.equal((await h(post({ text: 5 }), { user: 'u1' })).status, 400);
  assert.equal((await h(post({ text: 'x'.repeat(32001) }), { user: 'u1' })).status, 400);
  const none = await h(post({ text: 'no mention' }), { user: 'u1' });
  assert.deepEqual(await none.json(), { mention: false });
});

test('routes: tickets are bound to the signed-in user', async () => {
  const f = fakeFetch((url) => ({ body: url.endsWith('/v1/predictions') ? { id: 'p1', status: 'queued' } : doneReport }));
  const h = routesWith(createConjure({ url: 'https://c.example', key: 'k', fetch: f }));
  const started = await (await h(post({ text: '@conjure will it ship?' }), { user: 'alice' })).json();
  assert.equal(started.mention, true);
  assert.match(started.ticket, /^p1\.[\w-]{32}$/);
  const mine = await h(new Request(`https://app.example/api/conjure/${started.ticket}`), { user: 'alice' });
  assert.equal(mine.status, 200);
  assert.match((await mine.json()).text, /Likely ships/);
  const theirs = await h(new Request(`https://app.example/api/conjure/${started.ticket}`), { user: 'mallory' });
  assert.equal(theirs.status, 404);
  const forged = await h(new Request('https://app.example/api/conjure/p1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), { user: 'alice' });
  assert.equal(forged.status, 404);
  const fetchesBefore = f.calls.length;
  await h(new Request(`https://app.example/api/conjure/p2.${started.ticket.split('.')[1]}`), { user: 'alice' });
  assert.equal(f.calls.length, fetchesBefore, 'a ticket mac for another id must not reach the upstream');
  assert.equal((await h(new Request('https://app.example/api/conjure/a/b'), { user: 'alice' })).status, 404);
});

test('routes: upstream errors map to 429 or 502', async () => {
  const mk = (status) => routesWith(createConjure({ url: 'https://c.example', key: 'k', fetch: fakeFetch(() => ({ status, body: { error: 'nope' } })) }));
  assert.equal((await mk(429)(post({ text: '@conjure q?' }), { user: 'u' })).status, 429);
  const bad = await mk(500)(post({ text: '@conjure q?' }), { user: 'u' });
  assert.equal(bad.status, 502);
  assert.equal(bad.headers.get('cache-control'), 'no-store');
});

test('toWebRequest caps Node bodies at 64 KB and copies headers', async () => {
  const small = Object.assign(Readable.from([Buffer.from('{"text":"hi"}')]), {
    method: 'POST', url: '/api/conjure', headers: { 'content-type': 'application/json', 'x-multi': ['a', 'b'] },
  });
  const req = await toWebRequest(small, 'https://app.example');
  assert.equal(req.url, 'https://app.example/api/conjure');
  assert.equal(req.headers.get('x-multi'), 'a, b');
  assert.deepEqual(await req.json(), { text: 'hi' });
  const big = Object.assign(Readable.from([Buffer.alloc(40 * 1024), Buffer.alloc(40 * 1024)]), { method: 'POST', url: '/x', headers: {} });
  await assert.rejects(toWebRequest(big), /body too large/);
});

test('env helpers return null / 503 until both variables are set', async () => {
  assert.equal(conjureFromEnv({ CONJURE_URL: 'https://c.example' }), null);
  assert.equal(conjureFromEnv({ CONJURE_PRODUCT_KEY: 'k' }), null);
  assert.equal(typeof conjureFromEnv({ CONJURE_URL: 'https://c.example', CONJURE_PRODUCT_KEY: 'k' }).predict, 'function');
  const h = conjureRoutesFromEnv({});
  assert.equal((await h(post({ text: '@conjure q' }), { user: 'u' })).status, 503);
});
