// docs/play-data-safety.md must match the Android app's code: permissions, target SDK,
// ads switch, analytics settings, the account-deletion page. Play Console answers come from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const doc = read('docs/play-data-safety.md');
const manifest = read('mobile/android/app/src/main/AndroidManifest.xml');
const gradle = read('mobile/android/app/build.gradle');
const variables = read('mobile/android/variables.gradle');
const analytics = read('mobile/android/app/src/main/java/app/scalvs/Analytics.java');

test('the Play data safety doc exists and has the sections the form needs', () => {
  assert.ok(existsSync(join(root, 'docs/play-data-safety.md')));
  for (const heading of ['## Data types', '## Advertising', '## Permissions in the app', '## Account deletion', '## Target SDK']) {
    assert.ok(doc.includes(heading), `missing section ${heading}`);
  }
});

test('every permission in AndroidManifest.xml is named in the doc', () => {
  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(perms.length >= 3, 'manifest declares permissions');
  for (const p of perms) assert.ok(doc.includes(p), `doc does not mention ${p}`);
});

test('the manifest declares only the permissions the app uses (store rules section 4)', () => {
  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(perms, [
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.INTERNET',
    'android.permission.RECORD_AUDIO',
  ]);
  assert.doesNotMatch(manifest, /MODIFY_AUDIO_SETTINGS/);
});

test('every permission row in the doc table is still declared in the manifest', () => {
  const declared = new Set([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]));
  const rows = [...doc.matchAll(/^\| `(android\.permission\.[A-Z_]+)` \|/gm)].map((m) => m[1]);
  assert.ok(rows.length >= 3, 'doc table lists the permissions');
  for (const p of rows) assert.ok(declared.has(p), `doc lists ${p}, which the manifest no longer declares`);
});

test('the doc states the target SDK the build actually uses', () => {
  const target = variables.match(/targetSdkVersion\s*=\s*(\d+)/);
  const min = Number(target[1]);
  assert.ok(min >= 35, 'Play requires target API 35 or higher');
  assert.match(doc, new RegExp(`targetSdkVersion\\D*\\*\\*${min}\\*\\*`));
});

test('ads are off in every build type, and the doc says so', () => {
  const flags = [...gradle.matchAll(/buildConfigField "boolean", "ADS_ENABLED", "(true|false)"/g)].map((m) => m[1]);
  assert.ok(flags.length >= 2, 'debug and release both set ADS_ENABLED');
  assert.ok(flags.every((f) => f === 'false'), 'every build type has ads off');
  assert.match(doc, /off in every current build/);
  assert.match(read('mobile/www/ads-config.js'), /enabled:\s*false/);
});

test('the Amplitude settings in Analytics.java match what the doc says is collected', () => {
  for (const call of ['disableIpAddress()', 'disableAdid()', 'disableAppSetId()', 'disableLatLng()']) {
    assert.ok(analytics.includes(`.${call}`), `Analytics.java should ${call}`);
  }
  assert.match(analytics, /setLocationListening\(false\)/);
  assert.match(analytics, /setEnableDiagnostics\(false\)/);
  assert.match(doc, /autocapture/i);
});

test('the account-deletion page the doc points to exists', () => {
  assert.match(doc, /\/account\/delete\//);
  assert.ok(existsSync(join(root, 'account-delete.html')));
});

test('the doc holds no ad unit IDs, app IDs or the Amplitude key', () => {
  assert.doesNotMatch(doc, /ca-app-pub-/);
  assert.doesNotMatch(doc, /756c0bc80c5cb27386bfd7b2b13196c8/);
});

// Store rules section 4: back up only non-secret data. The WebView's folder (cookies, which hold the
// Cumulus ID session, and localStorage) is excluded from Auto Backup and device transfer.
const backupRules = read('mobile/android/app/src/main/res/xml/backup_rules.xml');
const extractionRules = read('mobile/android/app/src/main/res/xml/data_extraction_rules.xml');

test('the manifest points Auto Backup at rules files that exclude the WebView folder', () => {
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  for (const rules of [backupRules, extractionRules]) {
    assert.match(rules, /<exclude domain="root" path="app_webview\/" \/>/);
    assert.match(rules, /<exclude domain="file" path="app_webview\/" \/>/);
  }
});

test('the data extraction rules cover cloud backup and device transfer', () => {
  assert.match(extractionRules, /<cloud-backup>[\s\S]*app_webview\/[\s\S]*<\/cloud-backup>/);
  assert.match(extractionRules, /<device-transfer>[\s\S]*app_webview\/[\s\S]*<\/device-transfer>/);
});

// Store rules section 2: the in-app Delete account control exists (Earnings & account page). The doc must
// describe it as built, and must not still say it is missing (it was, before the control shipped).
const earningsView = read('src/views/earnings.js');

test('the doc says the in-app deletion control is built, and the control exists in the view', () => {
  assert.match(earningsView, /id="delete-account"/);
  assert.match(earningsView, /data-action="delete-ask"/);
  assert.match(doc, /\*\*In-app deletion:\*\* built\./);
  assert.match(doc, /#delete-account/);
  assert.doesNotMatch(doc, /not built yet/i);
});
