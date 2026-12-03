// AdMob IDs live in several native files as well as mobile/www/ads-config.js. Store rules section 3:
// debug builds use Google's test units, release builds use the production units, and every copy must agree.
// This test pins the copies together so a change in one place cannot quietly leave another behind.
// It only reads the files; nothing here turns ads on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const config = read('mobile/www/ads-config.js');
const sceneDelegate = read('mobile/ios/App/App/SceneDelegate.swift');
const infoPlist = read('mobile/ios/App/App/Info.plist');
const gradle = read('mobile/android/app/build.gradle');
const strings = read('mobile/android/app/src/main/res/values/strings.xml');
const capConfig = JSON.parse(read('mobile/capacitor.config.json'));

// Reads `key: 'value'` pairs out of the window.SCALVS_ADS object in ads-config.js.
const cfg = Object.fromEntries([...config.matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));

const GOOGLE_TEST_PUBLISHER = 'ca-app-pub-3940256099942544';

// The iOS banner Swift picks for the DEBUG branch and the #else (release) branch.
function swiftBanners() {
  const block = sceneDelegate.match(/#if DEBUG([\s\S]*?)#else([\s\S]*?)#endif/);
  assert.ok(block, 'SceneDelegate.swift has a #if DEBUG / #else / #endif banner block');
  const pick = (src) => src.match(/let banner = "([^"]+)"/)?.[1];
  return { debug: pick(block[1]), release: pick(block[2]) };
}

// The Android banner for the debug and release build types in build.gradle.
function gradleBanners() {
  const types = gradle.slice(gradle.indexOf('buildTypes {'));
  const pick = (name) => {
    const block = types.match(new RegExp(`\\b${name} \\{([\\s\\S]*?)\\n        \\}`));
    return block?.[1].match(/ADMOB_BANNER_ID", "\\"([^"\\]+)\\""/)?.[1];
  };
  return { debug: pick('debug'), release: pick('release') };
}

test('the iOS banner in SceneDelegate matches ads-config.js (test in debug, production in release)', () => {
  const s = swiftBanners();
  assert.equal(s.debug, cfg.testBannerIos);
  assert.equal(s.release, cfg.releaseBannerIos);
});

test('the Android banner in build.gradle matches ads-config.js (test in debug, production in release)', () => {
  const g = gradleBanners();
  assert.ok(g.debug && g.release, 'both build types declare ADMOB_BANNER_ID');
  assert.equal(g.debug, cfg.testBannerAndroid);
  assert.equal(g.release, cfg.releaseBannerAndroid);
});

test('debug builds only ever use Google test units, and release builds never do', () => {
  assert.ok(cfg.testBannerIos.startsWith(GOOGLE_TEST_PUBLISHER + '/'));
  assert.ok(cfg.testBannerAndroid.startsWith(GOOGLE_TEST_PUBLISHER + '/'));
  assert.equal(swiftBanners().debug.startsWith(GOOGLE_TEST_PUBLISHER + '/'), true);
  assert.equal(gradleBanners().debug.startsWith(GOOGLE_TEST_PUBLISHER + '/'), true);
  assert.equal(swiftBanners().release.startsWith(GOOGLE_TEST_PUBLISHER), false);
  assert.equal(gradleBanners().release.startsWith(GOOGLE_TEST_PUBLISHER), false);
});

test('the Android app ID matches in ads-config.js, strings.xml and capacitor.config.json', () => {
  const stringsId = strings.match(/name="admob_app_id"[^>]*>([^<]+)</)?.[1];
  assert.equal(stringsId, cfg.androidAppId);
  assert.equal(capConfig.plugins?.AdMob?.appIdAndroid, cfg.androidAppId);
});

test('the iOS app ID matches in ads-config.js, Info.plist and capacitor.config.json', () => {
  const plistId = infoPlist.match(/<key>GADApplicationIdentifier<\/key>\s*<string>([^<]+)</)?.[1];
  assert.equal(plistId, cfg.iosAppId);
  assert.equal(capConfig.plugins?.AdMob?.appIdIos, cfg.iosAppId);
});
