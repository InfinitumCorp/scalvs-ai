// Off switches for the web Amplitude boot (public/amplitude-boot.js). Store rules section 3 and the brief: no
// analytics without an off switch. Mixpanel already honours Global Privacy Control and an explicit off flag
// (scripts/mixpanel-vendor/init.mjs); Amplitude now does the same. The key itself is not printed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const bootSrc = readFileSync(join(here, '..', 'public', 'amplitude-boot.js'), 'utf8');

// Runs the boot script in a fresh sandbox with a fake initInfinitumAmplitude. Returns the calls it received.
function boot({ gpc, offFlag, hasInit = true } = {}) {
  const calls = [];
  const sandbox = {
    console,
    navigator: gpc === undefined ? {} : { globalPrivacyControl: gpc },
    initInfinitumAmplitude: hasInit ? (key) => calls.push(key) : undefined,
  };
  sandbox.window = sandbox;
  if (offFlag !== undefined) sandbox.__INFINITUM_AMPLITUDE_OFF__ = offFlag;
  vm.createContext(sandbox);
  vm.runInContext(bootSrc, sandbox);
  return calls;
}

test('with no signal, the SDK starts once with the public key', () => {
  const calls = boot();
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^[0-9a-f]{32}$/);
});

test('Global Privacy Control turns Amplitude off', () => {
  assert.deepEqual(boot({ gpc: true }), []);
});

test('an explicit off flag turns Amplitude off', () => {
  assert.deepEqual(boot({ offFlag: true }), []);
});

test('GPC set to false or absent does not turn Amplitude off', () => {
  assert.equal(boot({ gpc: false }).length, 1);
});

test('a page without the vendored SDK loaded does nothing and does not throw', () => {
  assert.deepEqual(boot({ hasInit: false }), []);
});

test('the boot script keeps the Mixpanel-style off switches in source', () => {
  assert.match(bootSrc, /__INFINITUM_AMPLITUDE_OFF__/);
  assert.match(bootSrc, /navigator\.globalPrivacyControl === true/);
});
