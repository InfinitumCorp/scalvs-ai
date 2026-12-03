// Store rules section 1: social sign-in buttons come only from the issuer's provider list, and iOS/macOS
// never offer Google without Sign in with Apple (App Store Guideline 4.8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProviders, loadSignInProviders, socialButtonsFor, signInHint, appPlatform, DEFAULT_ISSUER } from '../src/sign-in-providers.js';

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

test('signInHint names only the providers the issuer offers, for the platform', () => {
  assert.equal(signInHint(['google', 'apple']), 'Use your Cumulus ID, Google or Apple account.');
  assert.equal(signInHint(['google']), 'Use your Cumulus ID or Google account.');
  assert.equal(signInHint(['apple']), 'Use your Cumulus ID or Apple account.');
  assert.equal(signInHint([]), 'Use your Cumulus ID account.');
  assert.equal(signInHint(null), 'Use your Cumulus ID account.');
  // On iOS/macOS Google is not named without Sign in with Apple (App Store Guideline 4.8).
  assert.equal(signInHint(['google'], 'ios'), 'Use your Cumulus ID account.');
  assert.equal(signInHint(['google', 'apple'], 'ios'), 'Use your Cumulus ID, Google or Apple account.');
});

test('appPlatform reads the Capacitor shell and the desktop shell, and defaults to web', () => {
  assert.equal(appPlatform({ Capacitor: { getPlatform: () => 'ios' } }), 'ios');
  assert.equal(appPlatform({ Capacitor: { getPlatform: () => 'android' } }), 'android');
  assert.equal(appPlatform({ Capacitor: { getPlatform: () => 'web' } }), 'web');
  assert.equal(appPlatform({ scalvsDesktop: { platform: 'darwin' } }), 'macos');
  assert.equal(appPlatform({ scalvsDesktop: { platform: 'win32' } }), 'web');
  assert.equal(appPlatform({}), 'web');
});

test('on the iOS shell the signed-out copy does not name Google without Apple', () => {
  const ios = appPlatform({ Capacitor: { getPlatform: () => 'ios' } });
  assert.equal(signInHint(['google'], ios), 'Use your Cumulus ID account.');
  assert.equal(signInHint(['google', 'apple'], ios), 'Use your Cumulus ID, Google or Apple account.');
});

test('signInHint never names a provider the issuer did not return', () => {
  const hint = signInHint(['google']);
  assert.ok(!hint.includes('Apple'));
});

test('DEFAULT_ISSUER is the Cumulus ID issuer origin', () => {
  assert.equal(DEFAULT_ISSUER, 'https://id.cumuluscloud.app');
});
