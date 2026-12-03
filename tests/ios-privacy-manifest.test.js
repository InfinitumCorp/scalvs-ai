// The iOS app target ships PrivacyInfo.xcprivacy (App Store privacy manifest) and bundles it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const appDir = join(root, 'mobile/ios/App/App');
const manifest = readFileSync(join(appDir, 'PrivacyInfo.xcprivacy'), 'utf8');
const pbxproj = readFileSync(join(root, 'mobile/ios/App/App.xcodeproj/project.pbxproj'), 'utf8');

// Data types and purposes Apple accepts in NSPrivacyCollectedDataTypes.
const KNOWN_DATA_TYPES = new Set([
  'NSPrivacyCollectedDataTypeUserID', 'NSPrivacyCollectedDataTypeOtherUserContent',
  'NSPrivacyCollectedDataTypeProductInteraction', 'NSPrivacyCollectedDataTypeDeviceID',
  'NSPrivacyCollectedDataTypeEmailAddress', 'NSPrivacyCollectedDataTypeName',
  'NSPrivacyCollectedDataTypeCrashData', 'NSPrivacyCollectedDataTypePerformanceData',
  'NSPrivacyCollectedDataTypePhotosorVideos',
]);
const KNOWN_PURPOSES = new Set([
  'NSPrivacyCollectedDataTypePurposeAppFunctionality', 'NSPrivacyCollectedDataTypePurposeAnalytics',
  'NSPrivacyCollectedDataTypePurposeProductPersonalization', 'NSPrivacyCollectedDataTypePurposeOther',
  'NSPrivacyCollectedDataTypePurposeDeveloperAdvertising', 'NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising',
]);

// Every <string> value in the file, in order.
const strings = [...manifest.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);

test('the manifest is a complete XML plist with balanced dicts and arrays', () => {
  assert.match(manifest, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(manifest.trimEnd(), /<\/plist>$/);
  const count = (re) => (manifest.match(re) || []).length;
  assert.equal(count(/<dict>/g), count(/<\/dict>/g), 'dict tags balance');
  assert.equal(count(/<array>/g), count(/<\/array>/g), 'array tags balance');
});

test('tracking is declared off, with no tracking domains', () => {
  assert.match(manifest, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(manifest, /<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
});

test('the app does not request App Tracking Transparency, so "tracking false" holds', () => {
  const sources = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === 'node_modules' || name === 'Pods') continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(swift|m|js|mjs)$/.test(name)) sources.push(readFileSync(p, 'utf8'));
    }
  };
  walk(appDir);
  walk(join(root, 'mobile/www'));
  for (const src of sources) {
    assert.doesNotMatch(src, /requestTrackingAuthorization|ATTrackingManager/);
  }
});

test('every declared data type and purpose is one Apple defines', () => {
  const types = strings.filter((s) => s.startsWith('NSPrivacyCollectedDataType') && !s.includes('Purpose'));
  const purposes = strings.filter((s) => s.startsWith('NSPrivacyCollectedDataTypePurpose'));
  assert.ok(types.length > 0, 'at least one data type is declared');
  for (const t of types) assert.ok(KNOWN_DATA_TYPES.has(t), `unknown data type ${t}`);
  for (const p of purposes) assert.ok(KNOWN_PURPOSES.has(p), `unknown purpose ${p}`);
});

test('every collected data type declares linked, tracking and purposes', () => {
  const entries = manifest.split('<dict>').slice(2); // skip the root dict and the tracking entry
  const collected = entries.filter((e) => e.includes('NSPrivacyCollectedDataType</key>'));
  assert.ok(collected.length >= 3);
  for (const e of collected) {
    assert.match(e, /NSPrivacyCollectedDataTypeLinked<\/key>\s*<(true|false)\/>/);
    assert.match(e, /NSPrivacyCollectedDataTypeTracking<\/key>\s*<false\/>/);
    assert.match(e, /NSPrivacyCollectedDataTypePurposes<\/key>\s*<array>\s*<string>NSPrivacyCollectedDataTypePurpose/);
  }
});

test('photos attached in the composer are declared, and the code still sends them to the server', () => {
  // The composer's attach control accepts images; they travel in the /api/run body (src/runner.js).
  const grok = readFileSync(join(root, 'src/grok.js'), 'utf8');
  const runner = readFileSync(join(root, 'src/runner.js'), 'utf8');
  assert.match(grok, /accept="image\/\*/, 'attach control accepts images');
  assert.match(runner, /images: opts\.images,/, 'images are sent with the run');
  const entry = manifest.split('<dict>').find((e) => e.includes('NSPrivacyCollectedDataTypePhotosorVideos'));
  assert.ok(entry, 'photos or videos are declared');
  assert.match(entry, /NSPrivacyCollectedDataTypeLinked<\/key>\s*<true\/>/);
  assert.match(entry, /NSPrivacyCollectedDataTypeTracking<\/key>\s*<false\/>/);
  assert.match(entry, /NSPrivacyCollectedDataTypePurposeAppFunctionality/);
});

test('no audio is recorded or uploaded by the app, so no Audio Data type is declared', () => {
  // Voice input is the WebView's speech recognition (src/grok.js): the app reads only the text transcript.
  // If audio capture is ever added, declare NSPrivacyCollectedDataTypeAudioData here and in docs/play-data-safety.md.
  assert.doesNotMatch(manifest, /NSPrivacyCollectedDataTypeAudio/);
  const grok = readFileSync(join(root, 'src/grok.js'), 'utf8');
  assert.match(grok, /r\[0\]\.transcript/, 'voice input reads the recognised text');
  const sources = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === 'node_modules' || name === 'Pods') continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(swift|m|js|mjs|ts|jsx|tsx|java)$/.test(name)) sources.push(readFileSync(p, 'utf8'));
    }
  };
  walk(appDir);
  walk(join(root, 'mobile/www'));
  walk(join(root, 'src'));
  walk(join(root, 'api'));
  const capture = /getUserMedia|MediaRecorder|AVAudioRecorder|AVAudioEngine|installTap|AudioRecord\b/;
  for (const src of sources) assert.doesNotMatch(src, capture);
});

test('UserDefaults is declared with reason CA92.1', () => {
  assert.match(
    manifest,
    /<string>NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>CA92\.1<\/string>/,
  );
});

test('the app target bundles the manifest as a resource', () => {
  const fileRef = pbxproj.match(/(\w{24}) \/\* PrivacyInfo\.xcprivacy \*\/ = \{isa = PBXFileReference/);
  assert.ok(fileRef, 'file reference exists');
  const buildFile = pbxproj.match(/(\w{24}) \/\* PrivacyInfo\.xcprivacy in Resources \*\/ = \{isa = PBXBuildFile; fileRef = (\w{24})/);
  assert.ok(buildFile, 'build file exists');
  assert.equal(buildFile[2], fileRef[1], 'build file points at the file reference');
  assert.equal(pbxproj.split(`${buildFile[1]} /* PrivacyInfo.xcprivacy in Resources */,`).length - 1, 1, 'listed once in the Resources phase');
  assert.equal(pbxproj.split(`${fileRef[1]} /* PrivacyInfo.xcprivacy */,`).length - 1, 1, 'listed once in the App group');
});
