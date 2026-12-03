// The iOS app's Info.plist must carry a purpose string for every protected resource the app
// asks for, and the export-compliance flag (store rules section 4). Guards against a key being
// dropped or emptied in a later edit; the Xcode build itself is not run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const plist = readFileSync(join(root, 'mobile/ios/App/App/Info.plist'), 'utf8');

// Value that follows a key: <string>…</string>, <true/>, <false/> or <array>…</array>.
function valueOf(key) {
  const re = new RegExp(`<key>${key}</key>\\s*(<string>([\\s\\S]*?)</string>|<(true|false)/>|<array>)`);
  const m = plist.match(re);
  if (!m) return undefined;
  if (m[2] !== undefined) return m[2].trim();
  if (m[3] !== undefined) return m[3] === 'true';
  return 'array';
}

// Resources the app uses on iOS (Capacitor camera, photo picker and voice input). Each needs a
// non-empty purpose string, or the app is rejected or crashes on first use.
const PURPOSE_KEYS = [
  'NSMicrophoneUsageDescription',
  'NSCameraUsageDescription',
  'NSPhotoLibraryUsageDescription',
];

test('every protected resource the app uses has a non-empty purpose string', () => {
  for (const key of PURPOSE_KEYS) {
    const value = valueOf(key);
    assert.equal(typeof value, 'string', `${key} is present`);
    assert.ok(value.length >= 20, `${key} explains the use in a full sentence`);
  }
});

test('every NS*UsageDescription key in Info.plist is non-empty', () => {
  const keys = [...plist.matchAll(/<key>(NS[A-Za-z]*UsageDescription)<\/key>/g)].map((m) => m[1]);
  assert.ok(keys.length >= PURPOSE_KEYS.length, 'purpose strings are declared');
  for (const key of keys) {
    assert.ok(valueOf(key).length > 0, `${key} is not empty`);
  }
});

test('export compliance is declared: the app uses only exempt encryption (ITSAppUsesNonExemptEncryption = false)', () => {
  assert.equal(valueOf('ITSAppUsesNonExemptEncryption'), false);
});

test('the Info.plist is structurally balanced (every dict and array closes)', () => {
  const count = (s) => (plist.match(new RegExp(`<${s}>`, 'g')) || []).length;
  const closed = (s) => (plist.match(new RegExp(`</${s}>`, 'g')) || []).length;
  assert.equal(count('dict'), closed('dict'), 'dict tags balance');
  assert.equal(count('array'), closed('array'), 'array tags balance');
  assert.match(plist, /<plist[\s\S]*<\/plist>\s*$/, 'plist root is closed');
});
