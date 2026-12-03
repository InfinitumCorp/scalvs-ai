// Store rules section 1: social sign-in buttons come only from the issuer's provider list, and iOS/macOS
// never offer Google without Sign in with Apple (App Store Guideline 4.8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProviders, loadSignInProviders, socialButtonsFor } from '../src/sign-in-providers.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('parseProviders accepts ids, objects and a providers array; keeps only known providers', () => {
  assert.deepEqual(parseProviders(['google', 'apple']), ['google', 'apple']);
  assert.deepEqual(parseProviders([{ id: 'apple' }, { id: 'cognito' }]), ['apple']);
  assert.deepEqual(parseProviders({ providers: ['google'] }), ['google']);
  assert.deepEqual(parseProviders(['google', 'google']), ['google']);
});

test('parseProviders gives an empty list for unexpected shapes', () => {
  assert.deepEqual(parseProviders(null), []);
  assert.deepEqual(parseProviders({ ok: true }), []);
  assert.deepEqual(parseProviders('google'), []);
});

test('loadSignInProviders asks the issuer origin only, never the mirror path or query', async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url); return json({ providers: ['google'] }); };
  const list = await loadSignInProviders('https://id.cumuluscloud.app/some/path?x=1', fetchImpl);
  assert.deepEqual(seen, ['https://id.cumuluscloud.app/api/auth/providers']);
  assert.deepEqual(list, ['google']);
});

test('loadSignInProviders returns an empty list on failure, so no social button shows', async () => {
  assert.deepEqual(await loadSignInProviders('https://id.cumuluscloud.app', async () => json({}, 500)), []);
  assert.deepEqual(await loadSignInProviders('https://id.cumuluscloud.app', async () => { throw new Error('offline'); }), []);
  assert.deepEqual(await loadSignInProviders('not a url', async () => json(['apple'])), []);
});

test('loadSignInProviders passes a timeout signal to the request', async () => {
  let signal = null;
  const fetchImpl = async (url, init) => { signal = init.signal; return json(['google']); };
  assert.deepEqual(await loadSignInProviders('https://id.cumuluscloud.app', fetchImpl), ['google']);
  assert.ok(signal instanceof AbortSignal);
});

test('loadSignInProviders gives up on a hung issuer and returns an empty list', async () => {
  // A request that never answers but aborts when its signal does, like a real fetch.
  const hang = (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const started = Date.now();
  assert.deepEqual(await loadSignInProviders('https://id.cumuluscloud.app', hang, 20), []);
  assert.ok(Date.now() - started < 2000, 'the wait is bounded by the timeout');
});

test('socialButtonsFor shows nothing the issuer did not list', () => {
  assert.deepEqual(socialButtonsFor({ providers: [], platform: 'web' }), { google: false, apple: false });
  assert.deepEqual(socialButtonsFor({ providers: ['apple'], platform: 'android' }), { google: false, apple: true });
});

test('socialButtonsFor hides Google on iOS and macOS when Apple is not offered', () => {
  assert.deepEqual(socialButtonsFor({ providers: ['google'], platform: 'ios' }), { google: false, apple: false });
  assert.deepEqual(socialButtonsFor({ providers: ['google'], platform: 'macos' }), { google: false, apple: false });
});

test('socialButtonsFor keeps Google with Apple on iOS, and on web and Android without Apple', () => {
  assert.deepEqual(socialButtonsFor({ providers: ['google', 'apple'], platform: 'ios' }), { google: true, apple: true });
  assert.deepEqual(socialButtonsFor({ providers: ['google'], platform: 'web' }), { google: true, apple: false });
  assert.deepEqual(socialButtonsFor({ providers: ['google'], platform: 'android' }), { google: true, apple: false });
});
