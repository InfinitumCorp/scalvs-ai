// Drift guard for the web Amplitude setup (store rule 3, brief: "page views and sessions only").
// The browser SDK is vendored as a minified bundle (public/amplitude.vendor.js). Its defaults object `Hv` is
// passed to Xc(key, Hv) by initInfinitumAmplitude. No test pinned those defaults before this, so a rebuild or
// an edit could turn on element, form, network, web-vital or performance capture, or IP tracking, without failing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const vendor = read('public/amplitude.vendor.js');
const boot = read('public/amplitude-boot.js');
const swift = read('mobile/ios/App/App/AmplitudeBoot.swift');

// The defaults object, e.g. `var Hv={autocapture:{...},trackingOptions:{...},...};`
const defaults = vendor.match(/var Hv=(\{[\s\S]*?\});\s*function\s+Wv\(/);

test('the vendored SDK defines one defaults object and passes it to init', () => {
  assert.ok(defaults, 'Hv defaults object found in public/amplitude.vendor.js');
  assert.equal([...vendor.matchAll(/\bHv\b/g)].length, 2, 'Hv is declared once and used once (Xc(e,Hv))');
  assert.match(vendor, /Xc\(e,Hv\)/);
});

test('web autocapture is page views and sessions only', () => {
  const block = defaults[1].match(/autocapture:\{([^}]*)\}/);
  assert.ok(block, 'autocapture block found');
  const flags = Object.fromEntries([...block[1].matchAll(/(\w+):(!0|!1)/g)].map((m) => [m[1], m[2] === '!0']));
  const on = Object.keys(flags).filter((k) => flags[k]).sort();
  assert.deepEqual(on, ['pageViews', 'sessions'], 'only pageViews and sessions are on');
  for (const off of ['attribution', 'fileDownloads', 'formInteractions', 'elementInteractions', 'frustrationInteractions',
    'networkTracking', 'webVitals', 'performanceTracking', 'pageUrlEnrichment']) {
    assert.equal(flags[off], false, `${off} is off`);
  }
});

test('IP tracking, remote config, and diagnostics are off on the web', () => {
  assert.match(defaults[1], /trackingOptions:\{ipAddress:!1\}/);
  assert.match(defaults[1], /fetchRemoteConfig:!1/);
  assert.match(defaults[1], /remoteConfig:\{fetchRemoteConfig:!1\}/);
  assert.match(defaults[1], /enableDiagnostics:!1/);
});

test('the boot file passes only the public key, so it cannot override the defaults', () => {
  const calls = [...boot.matchAll(/initInfinitumAmplitude\(([^)]*)\)/g)].map((m) => m[1]);
  assert.equal(calls.length, 1, 'one init call');
  assert.match(calls[0], /^'[0-9a-f]{32}'$/, 'init call takes only a 32-char hex key');
});

test('the web key is the same public Amplitude key the iOS app uses', () => {
  const webKey = boot.match(/initInfinitumAmplitude\('([0-9a-f]{32})'\)/)[1];
  const iosKey = swift.match(/apiKey\s*=\s*"([0-9a-f]{32})"/)[1];
  assert.equal(webKey, iosKey);
});
