// The iOS app's property lists must parse. `plutil -lint` is the Apple check, but it needs a Mac shell, so this
// test parses every .plist and .xcprivacy in the app target with Python's plistlib (XML or binary, read-only).
// It does not replace Xcode's validation; it stops a malformed edit from reaching a build unnoticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..', 'mobile/ios/App/App');
const files = readdirSync(appDir)
  .filter((name) => name.endsWith('.plist') || name.endsWith('.xcprivacy'))
  .map((name) => join(appDir, name));

// Each file must load and its root must be a dictionary. Exit code 1 with the path on stderr on failure.
const PARSE_SCRIPT = [
  'import plistlib, sys',
  'for path in sys.argv[1:]:',
  '    with open(path, "rb") as handle:',
  '        root = plistlib.load(handle)',
  '    if not isinstance(root, dict):',
  '        sys.exit("root is not a dictionary: " + path)',
].join('\n');

function python3Available() {
  try {
    execFileSync('python3', ['-I', '-c', 'import plistlib'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('iOS app target has the property lists this test expects', () => {
  assert.ok(files.some((f) => f.endsWith('Info.plist')), 'Info.plist is in the app target');
  assert.ok(files.some((f) => f.endsWith('PrivacyInfo.xcprivacy')), 'PrivacyInfo.xcprivacy is in the app target');
});

test('every iOS app .plist and .xcprivacy parses as a property list', { skip: !python3Available() && 'python3 not available' }, () => {
  execFileSync('python3', ['-I', '-c', PARSE_SCRIPT, ...files], { stdio: 'pipe' });
});
