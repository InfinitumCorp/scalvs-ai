// HRVST usage collection: the official collector (vendored verbatim), its boot as app "scalvs",
// and the src/usage.js hook the app calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import { hrvstBoot, hrvstEndpoint } from '../scripts/hrvst-boot.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const URL_OK = 'https://hrvst.test/v1/usage';

test('endpoint: only https (http on localhost) ending in /v1/usage', () => {
  assert.equal(hrvstEndpoint(URL_OK), URL_OK);
  assert.equal(hrvstEndpoint('https://hrvst.test/v1/usage/'), URL_OK);
  assert.equal(hrvstEndpoint('http://localhost:8787/v1/usage'), 'http://localhost:8787/v1/usage');
  for (const bad of ['', undefined, 'http://hrvst.test/v1/usage', 'https://hrvst.test/', 'https://hrvst.test/v1/usage?x=1',
    'https://u:p@hrvst.test/v1/usage', 'javascript:alert(1)//v1/usage', 'https://hrvst.test/v1/usage";alert(1);"']) {
    assert.equal(hrvstEndpoint(bad), '', String(bad));
  }
});

test('boot is off without a URL or with HRVST=off', () => {
  assert.match(hrvstBoot({}), /HRVST is off/);
  assert.match(hrvstBoot({ HRVST_USAGE_URL: URL_OK, HRVST: 'off' }), /HRVST is off/);
  assert.match(hrvstBoot({ HRVST_USAGE_URL: 'http://evil.test/v1/usage' }), /HRVST is off/);
  const on = hrvstBoot({ HRVST_USAGE_URL: URL_OK });
  assert.match(on, /app: "scalvs"/);
  assert.match(on, /"https:\/\/hrvst\.test\/v1\/usage"/);
  // The committed stub stays off, so no host is baked into git.
  assert.match(read('public/hrvst-boot.js'), /HRVST is off/);
});

test('public/hrvst-usage.js is the official collector, unchanged', (t) => {
  const lf = (text) => text.replace(/\r\n/g, '\n'); // a checkout may use CRLF
  const vendored = lf(read('public/hrvst-usage.js')).replace(/^\/\*[^\n]*\*\/\n/, '');
  assert.match(vendored, /window\.HRVSTUsage = \{ init \}/);
  const source = join(root, '..', '_wt-hrvst-claude-8h', 'src', 'collector', 'hrvst-usage.js');
  if (!existsSync(source)) return t.skip('HRVST worktree not on this machine');
  assert.equal(vendored, lf(readFileSync(source, 'utf8')));
});

test('index.html loads the collector, then its boot', () => {
  const html = read('index.html');
  const a = html.indexOf('/public/hrvst-usage.js');
  const b = html.indexOf('/public/hrvst-boot.js');
  assert.ok(a > 0 && b > a);
  assert.ok(html.indexOf('/public/cumulus-bar.js') < a, 'Cumulus ID loads first');
});

/** Runs the collector and boot in a fake browser; returns the requests it made. */
function browser({ signedIn = true, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36', search = '', token = 'tok-123', storage, fail = false } = {}) {
  const requests = [];
  const listeners = {};
  const ctx = {
    navigator: { userAgent: ua },
    document: { visibilityState: 'visible', referrer: '', addEventListener() {} },
    location: { search, hostname: 'scalvs.app', pathname: '/' },
    URL, URLSearchParams, Uint8Array, Array, Math, crypto: globalThis.crypto,
    CumulusID: { token: () => (signedIn ? token : null) },
    localStorage: storage, atob, escape, decodeURIComponent,
    setTimeout: (fn) => { ctx.pending.push(fn); return ctx.pending.length; },
    clearTimeout() {},
    pending: [],
    Event: class { constructor(type) { this.type = type; } },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (e) => { (listeners[e.type] || []).forEach((fn) => fn(e)); return true; },
    fetch: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      if (fail) throw new Error('offline');
      return { ok: true, status: 200, json: async () => ({}) };
    },
    Date, JSON, Promise, Error, Object, String, Number,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/hrvst-usage.js'), ctx);
  vm.runInContext(hrvstBoot({ HRVST_USAGE_URL: URL_OK }), ctx);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
      const fns = ctx.pending.splice(0);
      fns.forEach((fn) => fn());
    }
  };
  return { ctx, requests, flush };
}

test('signed in: creates the collection record and sends app.open as app "scalvs" with the Cumulus ID token', async () => {
  const { ctx, requests, flush } = browser();
  ctx.SCALVS_USAGE.track('run.finish', { status: 'completed', email: 'a@b.c', user_name: 'x', task: 'x'.repeat(200) });
  await flush();
  const consent = requests.find((r) => r.url === `${URL_OK}/consents`);
  assert.ok(consent);
  assert.deepEqual(consent.body, { app: 'scalvs' });
  assert.equal(consent.init.headers.authorization, 'Bearer tok-123');
  assert.equal(consent.init.credentials, 'omit');
  const sent = requests.filter((r) => r.url === `${URL_OK}/events`).flatMap((r) => r.body.events);
  assert.ok(requests.filter((r) => r.url === `${URL_OK}/events`).every((r) => r.body.app === 'scalvs'));
  const open = sent.find((e) => e.name === 'app.open');
  assert.deepEqual(open.props, { platform: 'web' });
  const finish = sent.find((e) => e.name === 'run.finish');
  assert.deepEqual(finish.props, { status: 'completed' }, 'identity keys and long text dropped');
});

const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
function memoryStorage() {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('unsent events wait on the device for the same Cumulus ID account only', async () => {
  const storage = memoryStorage();
  const a = browser({ token: jwt({ sub: 'acct-a' }), storage, fail: true });
  a.ctx.SCALVS_USAGE.track('run.finish', { status: 'completed' });
  await a.flush();
  const kept = JSON.parse(storage.getItem('hrvst-usage:q:scalvs'));
  assert.equal(kept.owner, 'acct-a', 'kept under the token subject');
  assert.ok(kept.events.some((e) => e.name === 'run.finish'));
  // Next launch, same person: the earlier events go out.
  const again = browser({ token: jwt({ sub: 'acct-a' }), storage });
  await again.flush();
  assert.ok(again.requests.flatMap((r) => r.body.events || []).some((e) => e.name === 'run.finish'));
  // Next launch, someone else: the earlier person's events are dropped, not sent with this token.
  const s2 = memoryStorage();
  const b1 = browser({ token: jwt({ sub: 'acct-a' }), storage: s2, fail: true });
  b1.ctx.SCALVS_USAGE.track('run.finish', { status: 'failed' });
  await b1.flush();
  const b2 = browser({ token: jwt({ sub: 'acct-b' }), storage: s2 });
  await b2.flush();
  assert.ok(!b2.requests.flatMap((r) => r.body.events || []).some((e) => e.name === 'run.finish' && e.props?.status === 'failed'));
});

test('a token without a subject keeps nothing on the device', async () => {
  const storage = memoryStorage();
  const { ctx, flush } = browser({ token: 'not-a-jwt', storage, fail: true });
  ctx.SCALVS_USAGE.track('run.finish', { status: 'completed' });
  await flush();
  assert.equal(storage.getItem('hrvst-usage:q:scalvs'), null);
});

test('signed out: nothing is sent', async () => {
  const { ctx, requests, flush } = browser({ signedIn: false });
  ctx.SCALVS_USAGE.screen('/command');
  await flush();
  assert.equal(requests.length, 0);
});

test('platform is a coarse word, never the browser string', async () => {
  const cases = [
    ['Mozilla/5.0 (Linux; Android 15; KM4 Build/X; wv) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36', 'android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 'ios'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', 'web'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 SCALVS/0.1.0 Chrome/140 Electron/38.0.0 Safari/537.36', 'desktop'],
  ];
  for (const [ua, want] of cases) {
    const { requests, flush } = browser({ ua });
    await flush();
    const open = requests.flatMap((r) => r.body.events || []).find((e) => e.name === 'app.open');
    assert.equal(open.props.platform, want, ua);
  }
});

test('src/usage.js holds calls until the collector starts, then hands them over', async () => {
  const seen = [];
  const listeners = {};
  globalThis.window = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
  };
  try {
    const { track, screen, feature, resetUsage } = await import(`../src/usage.js?t=${Date.now()}`);
    resetUsage();
    screen('/command');
    track('run.start', { steps: 2 });
    feature('Skill Summarize');
    assert.equal(seen.length, 0);
    window.SCALVS_USAGE = {
      track: (name, props) => seen.push(['track', name, props]),
      screen: (...a) => seen.push(['screen', ...a]),
      feature: (...a) => seen.push(['feature', ...a]),
    };
    listeners['scalvs-usage'].forEach((fn) => fn());
    assert.deepEqual(seen, [['screen', '/command'], ['track', 'run.start', { steps: 2 }], ['feature', 'skill_summarize']]);
    screen('/studio', '/command');
    assert.deepEqual(seen.at(-1), ['screen', '/studio', '/command']);
    window.SCALVS_USAGE = { track: () => { throw new Error('boom'); } };
    screen('/command'); // a missing helper or a throw never breaks the app
    track('run.finish');
    for (let i = 0; i < 50; i++) track(`x${i}`);
  } finally {
    delete globalThis.window;
  }
});

test('screen views go out as screen.view with ids removed; UTM tags as one campaign.touch', async () => {
  const { ctx, requests, flush } = browser({ search: '?utm_source=telegram&utm_campaign=launch&email=a@b.c' });
  ctx.SCALVS_USAGE.screen('/share/run_12345abc', '/command');
  await flush();
  const sent = requests.filter((r) => r.url === `${URL_OK}/events`).flatMap((r) => r.body.events);
  const view = sent.find((e) => e.name === 'screen.view');
  assert.deepEqual(view.props, { route: '/share/:id', from: '/command' });
  const touch = sent.find((e) => e.name === 'campaign.touch');
  assert.deepEqual(touch.props, { utm_source: 'telegram', utm_campaign: 'launch', touch: 'first' });
  assert.ok(sent.every((e) => /^[A-Za-z0-9_-]{10,20}$/.test(e.eid)), 'each event has a dedup id');
});

test('feature use is reported by name only for search mentions and forecasts', async () => {
  const { readFileSync } = await import('node:fs');
  const runner = readFileSync(new URL('../src/runner.js', import.meta.url), 'utf8');
  const forecaster = readFileSync(new URL('../src/forecaster.js', import.meta.url), 'utf8');
  assert.match(runner, /feature\('search\.mention'\)/);
  assert.match(forecaster, /feature\('forecast\.start'\)/);
});
