// Drift guard for the native Amplitude setup. The iOS (AmplitudeBoot.swift) and Android (Analytics.java)
// configs must collect the same things: sessions, app lifecycles and screen views, with IP, city, DMA,
// region, location and ad IDs off, and no remote config. No test covered the iOS file before this, so a
// change there could add element or replay capture without any test failing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const swift = read('mobile/ios/App/App/AmplitudeBoot.swift');
const java = read('mobile/android/app/src/main/java/app/scalvs/Analytics.java');

// Code only: strip // line comments so the explanatory text in each file cannot satisfy a check.
const swiftCode = swift.replace(/\/\/.*$/gm, '');
const javaCode = java.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const set = (items) => [...new Set(items)].sort();

test('iOS and Android autocapture the same three things: sessions, app lifecycles, screen views', () => {
  const ios = swiftCode.match(/autocapture:\s*\[([^\]]*)\]/);
  assert.ok(ios, 'iOS autocapture list found');
  const iosSet = set([...ios[1].matchAll(/\.(\w+)/g)].map((m) => m[1]));
  const android = javaCode.match(/setAutocapture\(EnumSet\.of\(([\s\S]*?)\)\)/);
  assert.ok(android, 'Android autocapture set found');
  const androidSet = set([...android[1].matchAll(/AutocaptureOption\.(\w+)/g)].map((m) => m[1]));
  const expected = ['appLifecycles', 'screenViews', 'sessions'];
  assert.deepEqual(iosSet, expected, 'iOS autocapture is exactly sessions, app lifecycles, screen views');
  assert.deepEqual(androidSet, ['APP_LIFECYCLES', 'SCREEN_VIEWS', 'SESSIONS'], 'Android autocapture matches');
});

test('no element, form, replay or frustration autocapture is enabled on either platform', () => {
  const banned = /\b(elements?|forms?|replay|frustration|deepLinks|DEEP_LINKS|ELEMENT|FRUSTRATION|FORM)\b/i;
  const ios = swiftCode.match(/autocapture:\s*\[([^\]]*)\]/)[1];
  assert.doesNotMatch(ios, banned);
  const android = javaCode.match(/setAutocapture\(EnumSet\.of\(([\s\S]*?)\)\)/)[1];
  assert.doesNotMatch(android, banned);
});

test('IP, city, DMA, region, location and ad IDs are off on both platforms', () => {
  // iOS (Amplitude-Swift) and Android (analytics-android) name the same fields differently.
  for (const call of ['disableTrackIpAddress()', 'disableTrackCity()', 'disableTrackDMA()', 'disableTrackRegion()', 'disableTrackIDFV()']) {
    assert.ok(swiftCode.includes(`.${call}`), `iOS should ${call}`);
  }
  for (const call of ['disableIpAddress()', 'disableCity()', 'disableDma()', 'disableLatLng()', 'disableAdid()', 'disableAppSetId()']) {
    assert.ok(javaCode.includes(`.${call}`), `Android should ${call}`);
  }
  assert.match(javaCode, /setUseAdvertisingIdForDeviceId\(false\)/);
  assert.match(javaCode, /setUseAppSetIdForDeviceId\(false\)/);
  assert.match(javaCode, /setLocationListening\(false\)/);
});

test('remote config and diagnostics are off on both platforms, and both use the US zone', () => {
  assert.match(swiftCode, /enableAutoCaptureRemoteConfig:\s*false/);
  assert.match(swiftCode, /enableDiagnostics:\s*false/);
  assert.match(swiftCode, /serverZone:\s*\.US/);
  assert.match(javaCode, /setEnableAutocaptureRemoteConfig\(false\)/);
  assert.match(javaCode, /setEnableDiagnostics\(false\)/);
  assert.match(javaCode, /setServerZone\(ServerZone\.US\)/);
});

test('both native files use the same public Amplitude API key', () => {
  const iosKey = swiftCode.match(/apiKey\s*=\s*"([0-9a-f]{32})"/);
  const androidKey = javaCode.match(/API_KEY\s*=\s*"([0-9a-f]{32})"/);
  assert.ok(iosKey && androidKey, 'both keys found');
  assert.equal(iosKey[1], androidKey[1], 'iOS and Android keys match');
});
