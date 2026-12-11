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

test('Android: no backup of the WebView profile, and ads config is set before the shell page runs', () => {
  const manifest = readFileSync(join(root, 'mobile/android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  statSync(join(root, 'mobile/android/app/src/main/res/xml/data_extraction_rules.xml'));
  const main = readFileSync(join(root, 'mobile/android/app/src/main/java/app/scalvs/MainActivity.java'), 'utf8');
  assert.match(main, /addDocumentStartJavaScript\(/);
  assert.match(main, /SHELL_ORIGIN = "https:\/\/localhost"/);
  assert.equal(cap.server?.hostname ?? 'localhost', 'localhost', 'the document-start script is scoped to https://localhost');
});

test('phone apps send Amplitude sessions and screen views only (no app lifecycle events)', () => {
  const android = readFileSync(join(root, 'mobile/android/app/src/main/java/app/scalvs/Analytics.java'), 'utf8');
  assert.match(android, /AutocaptureOption\.SESSIONS/);
  assert.match(android, /AutocaptureOption\.SCREEN_VIEWS/);
  assert.doesNotMatch(android, /AutocaptureOption\.(APP_LIFECYCLES|DEEP_LINKS|ELEMENT_INTERACTIONS|FRUSTRATION_INTERACTIONS|NETWORK_TRACKING)/);
  const ios = readFileSync(join(root, 'mobile/ios/App/App/AmplitudeBoot.swift'), 'utf8');
  assert.match(ios, /autocapture: \[\.sessions, \.screenViews\]/);
  const instrumented = readFileSync(join(root, 'mobile/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java'), 'utf8');
  assert.match(instrumented, /"app\.scalvs"/, 'the device test checks this app\'s real package name');
});
