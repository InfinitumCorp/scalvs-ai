// Behavioural guard for the optional AdMob banner (mobile/www/ads.js). Store rules section 3:
// ads stay off by default, and the UMP consent step runs before any ad request.
// Nothing here changes ads.js; the test pins down what it already does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const adsSrc = readFileSync(join(root, 'mobile/www/ads.js'), 'utf8');
const configSrc = readFileSync(join(root, 'mobile/www/ads-config.js'), 'utf8');

// Loads ads-config.js and ads.js into a fresh sandbox with a fake Capacitor AdMob plugin.
// `opts.platform` is what Capacitor.getPlatform() returns; `opts.consent` is the requestConsentInfo result.
function load({ platform = 'ios', consent, debugFlag, enabledFlag, plugin = true } = {}) {
  const calls = [];
  const record = (name, value) => async (...args) => {
    calls.push([name, ...args]);
    return value;
  };
  const AdMob = plugin
    ? {
        requestConsentInfo: record('requestConsentInfo', consent),
        showConsentForm: record('showConsentForm', { canRequestAds: true, status: 'OBTAINED' }),
        initialize: record('initialize', undefined),
        showBanner: record('showBanner', undefined),
      }
    : undefined;
  const sandbox = {
    Capacitor: { getPlatform: () => platform, Plugins: { AdMob } },
    console,
  };
  sandbox.window = sandbox;
  if (debugFlag !== undefined) sandbox.SCALVS_ADS_DEBUG = debugFlag;
  if (enabledFlag !== undefined) sandbox.SCALVS_ADS_ENABLED = enabledFlag;
  vm.createContext(sandbox);
  vm.runInContext(configSrc, sandbox);
  vm.runInContext(adsSrc, sandbox);
  return { sandbox, calls };
}

test('ads are off by default in the shipped config', () => {
  const { sandbox } = load();
  assert.equal(sandbox.SCALVS_ADS.enabled, false);
  assert.equal(sandbox.scalvsAdsEnabled(), false);
});

test('with ads off, nothing reaches the AdMob plugin', async () => {
  const { sandbox, calls } = load({ consent: { canRequestAds: true, status: 'NOT_REQUIRED' } });
  const shown = await sandbox.startScalvsAds();
  assert.equal(shown, false);
  assert.deepEqual(calls, []);
});

test('on web there is no ad request even when ads are enabled', async () => {
  const { sandbox, calls } = load({ platform: 'web', enabledFlag: true, consent: { canRequestAds: true } });
  assert.equal(await sandbox.startScalvsAds(), false);
  assert.deepEqual(calls, []);
});

test('a missing AdMob plugin returns false without throwing', async () => {
  const { sandbox } = load({ enabledFlag: true, plugin: false });
  assert.equal(await sandbox.startScalvsAds(), false);
});

test('a required consent form is shown before initialize, and no banner appears when ads cannot be requested', async () => {
  const { sandbox, calls } = load({
    enabledFlag: true,
    consent: { isConsentFormAvailable: true, status: 'REQUIRED', canRequestAds: false },
  });
  // The form returns canRequestAds: true in the fake, so override it to model a user who declined.
  sandbox.Capacitor.Plugins.AdMob.showConsentForm = async () => {
    calls.push(['showConsentForm']);
    return { canRequestAds: false, status: 'DECLINED' };
  };
  assert.equal(await sandbox.startScalvsAds(), false);
  assert.deepEqual(calls.map((c) => c[0]), ['requestConsentInfo', 'showConsentForm']);
});

test('consent required and granted: consent form first, then initialize, then a banner', async () => {
  const { sandbox, calls } = load({
    enabledFlag: true,
    debugFlag: true,
    consent: { isConsentFormAvailable: true, status: 'REQUIRED', canRequestAds: false },
  });
  assert.equal(await sandbox.startScalvsAds(), true);
  assert.deepEqual(calls.map((c) => c[0]), ['requestConsentInfo', 'showConsentForm', 'initialize', 'showBanner']);
});

test('consent not required: no form, and the banner is requested straight away', async () => {
  const { sandbox, calls } = load({
    enabledFlag: true,
    debugFlag: true,
    consent: { isConsentFormAvailable: false, status: 'NOT_REQUIRED', canRequestAds: true },
  });
  assert.equal(await sandbox.startScalvsAds(), true);
  assert.deepEqual(calls.map((c) => c[0]), ['requestConsentInfo', 'initialize', 'showBanner']);
});

test('debug builds use Google test units and flag the request as testing', async () => {
  const { sandbox, calls } = load({
    platform: 'ios',
    enabledFlag: true,
    debugFlag: true,
    consent: { isConsentFormAvailable: false, status: 'NOT_REQUIRED', canRequestAds: true },
  });
  await sandbox.startScalvsAds();
  const banner = calls.find((c) => c[0] === 'showBanner')[1];
  assert.equal(banner.adId, 'ca-app-pub-3940256099942544/2934735716');
  assert.equal(banner.isTesting, true);
  assert.equal(calls.find((c) => c[0] === 'initialize')[1].initializeForTesting, true);
});

test('release builds use the production unit and are not flagged as testing', async () => {
  const { sandbox, calls } = load({
    platform: 'android',
    enabledFlag: true,
    debugFlag: false,
    consent: { isConsentFormAvailable: false, status: 'NOT_REQUIRED', canRequestAds: true },
  });
  await sandbox.startScalvsAds();
  const banner = calls.find((c) => c[0] === 'showBanner')[1];
  assert.equal(banner.adId, 'ca-app-pub-7308175971826620/3564925547');
  assert.equal(banner.isTesting, false);
});

test('a failed consent check returns false and allows a retry', async () => {
  const { sandbox, calls } = load({ enabledFlag: true, debugFlag: true, consent: { canRequestAds: true } });
  const plugin = sandbox.Capacitor.Plugins.AdMob;
  plugin.requestConsentInfo = async () => {
    calls.push(['requestConsentInfo']);
    throw new Error('network');
  };
  assert.equal(await sandbox.startScalvsAds(), false);
  // inflight is cleared on failure, so a second call tries again.
  plugin.requestConsentInfo = async () => {
    calls.push(['requestConsentInfo']);
    return { isConsentFormAvailable: false, status: 'NOT_REQUIRED', canRequestAds: true };
  };
  assert.equal(await sandbox.startScalvsAds(), true);
});
