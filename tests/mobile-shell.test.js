// The phone apps open mobile/www/index.html, which probes each host for one
// file and opens whichever host serves it fully first. If that file stops being
// part of the web build, every host "fails" and the app never gets past
// "Connecting..." - so keep the shell, the build and the Capacitor config in step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shell = readFileSync(join(root, 'mobile/www/index.html'), 'utf8');
const build = readFileSync(join(root, 'scripts/build-assets.mjs'), 'utf8');
const cap = JSON.parse(readFileSync(join(root, 'mobile/capacitor.config.json'), 'utf8'));

const PROBE = /var PROBE = '([^']+)'/.exec(shell)?.[1];
const HOSTS = JSON.parse((/var HOSTS = (\[[^\]]*\])/.exec(shell)?.[1] || '[]').replace(/'/g, '"'));

test('the shell names a probe file and at least one host', () => {
  assert.ok(PROBE, 'PROBE not found in mobile/www/index.html');
  assert.ok(PROBE.startsWith('/public/'), 'probe must be under /public/ (the only static folder the build copies besides src/)');
  assert.ok(HOSTS.length > 0);
});

test('the probe file is in the repo, copied by the build, and big enough to catch throttling', () => {
  const file = join(root, PROBE.slice(1));
  const size = statSync(file).size;
  // Throttled links stall after about 16 KB; the shell relies on a ~28 KB file.
  assert.ok(size > 20 * 1024, `${PROBE} is only ${size} bytes`);
  assert.match(build, /cpSync\('public', 'dist\/public'/, 'build no longer copies public/ into dist/');
});

test('every probed host is allowed to load inside the app', () => {
  for (const base of HOSTS) {
    const host = new URL(base).hostname;
    assert.ok(cap.server.allowNavigation.includes(host), `${host} missing from capacitor allowNavigation`);
    assert.equal(new URL(base).protocol, 'https:');
  }
});

test('an older attempt failing does not show "offline" while a newer attempt is still probing', async () => {
  const { runInNewContext } = await import('node:vm');
  const code = /<script>\s*([\s\S]*?)<\/script>/.exec(shell.slice(shell.indexOf('<script>')))[1];
  const els = { status: { hidden: false }, offline: { hidden: true }, retry: {} };
  const images = []; const listeners = {}; let replaced = null;
  class Image { constructor() { images.push(this); } }
  const ctx = {
    Image, Promise, Error, Date,
    setTimeout: () => 0, clearTimeout: () => {},
    document: { getElementById: (id) => els[id] },
    location: { replace: (u) => { replaced = u; } },
    window: { addEventListener: (t, f) => { listeners[t] = f; } },
  };
  runInNewContext(code, ctx);
  const first = images.splice(0);            // attempt 1 (at launch) is probing
  listeners.online();                        // the network comes back: attempt 2 starts
  const second = images.splice(0);
  for (const img of first) img.onerror();    // attempt 1 fails late
  await new Promise((r) => setImmediate(r));
  assert.equal(els.offline.hidden, true, 'a stale attempt hid "Connecting…" behind the offline message');
  second[0].onload();                        // attempt 2 reaches the first host
  await new Promise((r) => setImmediate(r));
  assert.equal(replaced, `${HOSTS[0]}/#/command`);
  for (const img of second) img.onerror?.();
});
