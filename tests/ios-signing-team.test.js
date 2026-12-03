// The iOS app target sets the Apple Developer Team ID (store rules: "set DEVELOPMENT_TEAM = WBD4HHG5RP").
// The Team ID is not secret. Both build configurations of the App target must carry it, so Debug
// and Release builds sign with the same team.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pbxproj = readFileSync(join(root, 'mobile/ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
const TEAM_ID = 'WBD4HHG5RP';

// The XCBuildConfiguration blocks whose settings set the app's bundle id.
function appConfigurations() {
  const blocks = [...pbxproj.matchAll(/(\t\t\w+ \/\* (\w+) \*\/ = \{\n\t\t\tisa = XCBuildConfiguration;[\s\S]*?\n\t\t\};)/g)];
  return blocks
    .map((m) => ({ name: m[2], body: m[1] }))
    .filter((b) => b.body.includes('PRODUCT_BUNDLE_IDENTIFIER = app.scalvs;'));
}

test('the App target has Debug and Release configurations', () => {
  const names = appConfigurations().map((c) => c.name).sort();
  assert.deepEqual(names, ['Debug', 'Release']);
});

test('every App configuration sets DEVELOPMENT_TEAM to the Apple Team ID', () => {
  for (const c of appConfigurations()) {
    assert.match(c.body, new RegExp(`DEVELOPMENT_TEAM = ${TEAM_ID};`), `${c.name} sets the team`);
  }
});

test('the Team ID is the only DEVELOPMENT_TEAM value in the project', () => {
  const values = [...pbxproj.matchAll(/DEVELOPMENT_TEAM = ([^;]+);/g)].map((m) => m[1]);
  assert.ok(values.length >= 2);
  assert.deepEqual([...new Set(values)], [TEAM_ID]);
});
