// AdMob wiring in the phone apps: the ids in every native file agree with
// mobile/www/ads-config.js, debug builds only use Google's TEST units, and
// mobile/www/ads.js shows the right banner (or none).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');

const TEST_PUBLISHER = 'ca-app-pub-3940256099942544';

function loadConfig() {
  const ctx = { window: {} };
  vm.runInNewContext(read('mobile/www/ads-config.js'), ctx);
  return ctx.window.SCALVS_ADS;
}

test('ads-config: test units are Google samples, real units are SCALVS.ai', () => {
  const cfg = loadConfig();
  assert.ok(cfg.testBannerAndroid.startsWith(TEST_PUBLISHER + '/'));
  assert.ok(cfg.testBannerIos.startsWith(TEST_PUBLISHER + '/'));
  for (const id of [cfg.releaseBannerAndroid, cfg.releaseBannerIos]) {
    assert.match(id, /^ca-app-pub-\d+\/\d+$/);
    assert.ok(!id.startsWith(TEST_PUBLISHER));
  }
  assert.match(cfg.androidAppId, /^ca-app-pub-\d+~\d+$/);
  assert.match(cfg.iosAppId, /^ca-app-pub-\d+~\d+$/);
  assert.equal(cfg.enabled, true);
});

test('native files use the same AdMob ids as ads-config', () => {
  const cfg = loadConfig();
  const cap = JSON.parse(read('mobile/capacitor.config.json'));
  assert.equal(cap.plugins.AdMob.appIdAndroid, cfg.androidAppId);
  assert.equal(cap.plugins.AdMob.appIdIos, cfg.iosAppId);
  assert.ok(read('mobile/android/app/src/main/res/values/strings.xml').includes(`>${cfg.androidAppId}<`));
  assert.ok(read('mobile/android/app/src/main/AndroidManifest.xml').includes('com.google.android.gms.ads.APPLICATION_ID'));
  const plist = read('mobile/ios/App/App/Info.plist');
  assert.match(plist, new RegExp(`<key>GADApplicationIdentifier</key>\\s*<string>${cfg.iosAppId}</string>`));
  assert.ok(plist.includes('SKAdNetworkItems'));

  const gradle = read('mobile/android/app/build.gradle');
  const debug = gradle.slice(gradle.indexOf('debug {'), gradle.indexOf('release {', gradle.indexOf('debug {')));
  const release = gradle.slice(gradle.indexOf('release {', gradle.indexOf('buildTypes')));
  assert.ok(debug.includes(`\\"${cfg.testBannerAndroid}\\"`), 'debug uses the TEST unit');
  assert.ok(release.includes(`\\"${cfg.releaseBannerAndroid}\\"`), 'release uses the real unit');
  const flags = [...gradle.matchAll(/"ADS_ENABLED", "(true|false)"/g)].map((m) => m[1]);
  assert.equal(flags.length, 3);
  assert.ok(flags.every((f) => f === String(cfg.enabled)), 'ADS_ENABLED agrees everywhere');

  const swift = read('mobile/ios/App/App/SceneDelegate.swift');
  const [dbg, rel] = swift.split('#else');
  assert.ok(dbg.includes(`"${cfg.testBannerIos}"`));
  assert.ok(rel.includes(`"${cfg.releaseBannerIos}"`));
  assert.ok(swift.includes(`static let adsEnabled = ${cfg.enabled}`));
});

test('native config is set at document start, not after a delay', () => {
  const swift = read('mobile/ios/App/App/SceneDelegate.swift');
  assert.ok(swift.includes('injectionTime: .atDocumentStart'));
  assert.ok(!swift.includes('asyncAfter'));
  assert.ok(swift.includes('ScalvsBridgeViewController()'));
  const java = read('mobile/android/app/src/main/java/app/scalvs/MainActivity.java');
  assert.ok(java.includes('addDocumentStartJavaScript'));
  assert.ok(java.includes('AdInset.attach(web)'));
  // The banner id is escaped for a single-quoted JS string: backslashes first, then quotes.
  assert.ok(java.includes(`.replace("\\\\", "\\\\\\\\").replace("'", "\\\\'")`));
});

function fakeAdMob({ platform = 'android', consent = { canRequestAds: true, status: 'OBTAINED' }, fail = false } = {}) {
  const calls = [];
  const AdMob = {
    requestConsentInfo: async () => { calls.push(['consent']); if (fail) throw new Error('no network'); return consent; },
    showConsentForm: async () => { calls.push(['form']); return { canRequestAds: true, status: 'OBTAINED' }; },
    initialize: async (o) => { calls.push(['init', o]); },
    showBanner: async (o) => { calls.push(['banner', o]); },
  };
  return { calls, Capacitor: { getPlatform: () => platform, Plugins: { AdMob } } };
}

function loadAds(win) {
  const ctx = { window: win, Promise };
  vm.runInNewContext(read('mobile/www/ads-config.js'), ctx);
  vm.runInNewContext(read('mobile/www/ads.js'), ctx);
  return ctx.window;
}

test('ads.js: debug build shows the TEST banner at the bottom', async () => {
  const { calls, Capacitor } = fakeAdMob();
  const w = loadAds({ Capacitor, SCALVS_ADS_DEBUG: true, SCALVS_ADS_ENABLED: true });
  assert.equal(await w.startScalvsAds(), true);
  const banner = calls.find((c) => c[0] === 'banner')[1];
  assert.equal(banner.adId, w.SCALVS_ADS.testBannerAndroid);
  assert.equal(banner.position, 'BOTTOM_CENTER');
  assert.equal(banner.isTesting, true);
});

test('ads.js: release build uses the native banner id', async () => {
  const { calls, Capacitor } = fakeAdMob({ platform: 'ios' });
  const cfg = loadConfig();
  const w = loadAds({ Capacitor, SCALVS_ADS_DEBUG: false, SCALVS_ADS_ENABLED: true, SCALVS_ADMOB_BANNER_ID: cfg.releaseBannerIos });
  assert.equal(await w.startScalvsAds(), true);
  const banner = calls.find((c) => c[0] === 'banner')[1];
  assert.equal(banner.adId, cfg.releaseBannerIos);
  assert.equal(banner.isTesting, false);
  assert.equal(calls.find((c) => c[0] === 'init')[1].initializeForTesting, false);
});

test('ads.js: no banner when disabled, on the web, or without consent', async () => {
  let f = fakeAdMob();
  assert.equal(await loadAds({ Capacitor: f.Capacitor, SCALVS_ADS_ENABLED: false }).startScalvsAds(), false);
  assert.equal(f.calls.length, 0);

  f = fakeAdMob({ platform: 'web' });
  assert.equal(await loadAds({ Capacitor: f.Capacitor }).startScalvsAds(), false);
  assert.equal(f.calls.length, 0);

  f = fakeAdMob({ consent: { canRequestAds: false, status: 'REQUIRED', isConsentFormAvailable: false } });
  assert.equal(await loadAds({ Capacitor: f.Capacitor }).startScalvsAds(), false);
  assert.ok(!f.calls.some((c) => c[0] === 'banner'));
});

test('ads.js: shows the consent form when required, then the banner', async () => {
  const f = fakeAdMob({ consent: { canRequestAds: false, status: 'REQUIRED', isConsentFormAvailable: true } });
  assert.equal(await loadAds({ Capacitor: f.Capacitor }).startScalvsAds(), true);
  assert.deepEqual(f.calls.map((c) => c[0]), ['consent', 'form', 'init', 'banner']);
});

test('ads.js: one start at a time, and a failure can be retried', async () => {
  const f = fakeAdMob({ fail: true });
  const w = loadAds({ Capacitor: f.Capacitor });
  const a = w.startScalvsAds();
  assert.equal(w.startScalvsAds(), a);
  assert.equal(await a, false);
  assert.notEqual(w.startScalvsAds(), a, 'a failed start is not cached');
});

test('ads.js: iOS asks for tracking permission once, after consent and before ads; Android never', async () => {
  let asked = 0;
  const ios = fakeAdMob({ platform: 'ios' });
  ios.Capacitor.Plugins.AdMob.trackingAuthorizationStatus = async () => { ios.calls.push(['att-status']); return { status: 'notDetermined' }; };
  ios.Capacitor.Plugins.AdMob.requestTrackingAuthorization = async () => { asked++; ios.calls.push(['att']); };
  assert.equal(await loadAds({ Capacitor: ios.Capacitor }).startScalvsAds(), true);
  assert.deepEqual(ios.calls.map((c) => c[0]), ['consent', 'att-status', 'att', 'init', 'banner']);
  assert.equal(asked, 1);

  const decided = fakeAdMob({ platform: 'ios' });
  decided.Capacitor.Plugins.AdMob.trackingAuthorizationStatus = async () => ({ status: 'denied' });
  decided.Capacitor.Plugins.AdMob.requestTrackingAuthorization = async () => { throw new Error('must not ask again'); };
  assert.equal(await loadAds({ Capacitor: decided.Capacitor }).startScalvsAds(), true, 'denied tracking still shows (non-personalized) ads');

  const android = fakeAdMob();
  android.Capacitor.Plugins.AdMob.trackingAuthorizationStatus = async () => { throw new Error('iOS only'); };
  assert.equal(await loadAds({ Capacitor: android.Capacitor }).startScalvsAds(), true);
});

test('store rules: no app-data backup on Android; iOS privacy manifest declared and bundled', () => {
  assert.match(read('mobile/android/app/src/main/AndroidManifest.xml'), /android:allowBackup="false"/);
  const p = read('mobile/ios/App/App/PrivacyInfo.xcprivacy');
  assert.match(p, /NSPrivacyTracking<\/key>\s*<true\/>/);
  for (const reason of ['CA92.1', 'C617.1', '35F9.1', 'E174.1']) assert.ok(p.includes(reason), reason);
  assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /PrivacyInfo\.xcprivacy in Resources/);
  assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /DEVELOPMENT_TEAM = WBD4HHG5RP/);
});
