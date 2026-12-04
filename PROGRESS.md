# SCALVS.ai build progress

Times are Europe/Moscow.

## Ship checklist (kept current, 3 December 2026)

Round 21 (4 Dec round, this session): verification and Android gate, no product code changed.
- Checks: `npm test` 375/375 pass; `npm run check` syntax OK (72 files); `npm run build` `dist/` ready.
- Android gate (`mobile/`): `npx cap sync android` OK; `gradlew assembleDebug` BUILD SUCCESSFUL; `gradlew testDebugUnitTest` BUILD SUCCESSFUL; `gradlew lintDebug` BUILD SUCCESSFUL (48 s, 235 tasks). Debug APK installed on device 14840705AJ005129 (`adb install -r`, Success), `app.scalvs` launched and still running after 12 s (pid 926), logcat `FATAL EXCEPTION` 0, `ANR in app.scalvs` 0.
- AdMob: Android banner id escaping is in `MainActivity.java` (`\` then `'`); release units remain the existing SCALVS ids in `mobile/www/ads-config.js`; debug builds use Google TEST units. No ids invented.
- HRVST: `public/hrvst-usage.js` matches the official collector `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` except the vendored header line. Collection stays idle until `HRVST_USAGE_URL` is set (no production host invented). Store rule 5 consent gate is still William's decision.
- Cognito (store rule 0): `git grep -i cognito` finds only the guard tests and the rejected-issuer case in `tests/scalvs-agent.test.js`.
- Not done this round (next increments, each needs its own tested change): skill sharing and an agent marketplace (neither exists in `src/` or `api/`). Existing features already cover memory, templates, schedules and voice.
- Open for William (see `_WILLIAM-6H-QUEUE.md`): redeploy of id.cumuluscloud.app (Cognito still on the live build, Apple credentials), the Cumulus ID `provider=google|apple` hint, the HRVST consent-gate decision, production AdMob units, Apple signing and the Play upload key.

Round 20 (3 Dec, 12h session, about 16:20 MSK): Android gate run ONLINE, no product code changed.
- Checks: `npm test` 365/365 pass, `npm run check` syntax OK (71 files), `npm run build` `dist/` ready.
- Android gate, online (Google Maven now resolves from this PC; the offline workaround in round 18 is no longer needed): `npx cap sync android` (from `mobile/`) OK. `gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL, 235 tasks. Debug APK `install -r` Success on TECNO KM4 (`14840705AJ005129`), `app.scalvs` launched and alive after 15 s, `FATAL EXCEPTION` 0, `ANR in app.scalvs` 0.
- Store rules re-checked: Cognito only in tests and this file; `PrivacyInfo.xcprivacy` present; `ITSAppUsesNonExemptEncryption` and `NSUserTrackingUsageDescription` present in iOS `Info.plist`; Android `targetSdkVersion` 36; in-app Delete account in `src/views/earnings.js` and `src/account.js`; sign-in providers shown only from `/api/auth/providers` (`src/sign-in-providers.js`).
- HRVST: `public/hrvst-usage.js` still matches the official collector except the vendored header line. Collection stays idle until `HRVST_USAGE_URL` is set. Store rule 5 (consent gate) is still William's decision.
- Still open, needs a product call or William (not changed here): "Connections are simulated in this prototype" and "Reset all prototype data?" copy (`src/i18n/catalogs.js`); "Coming soon" tags on FIRM suite tiles (`src/firm/firm-suite.js`); `provider=google|apple` hint in `infinitum-nexus` `packages/cid` and the `id.cumuluscloud.app` redeploy; production AdMob units; Apple signing and the Play upload key; HRVST consent gate.

Round 18 (3 Dec, about 11:20 MSK, 12h session): verification round, no product code changed.
- Checks: `npm test` 365/365, `npm run check` syntax OK (71 files), `npm run build` `dist/` ready. Working tree clean before this entry.
- Store rule 0 (Cognito): `git grep -i cognito` finds only `tests/no-cognito.test.js`, `tests/sign-in-providers.test.js`, `tests/no-own-sign-in.test.js`, and the rejected-issuer case in `tests/scalvs-agent.test.js`. No sign-in path or SDK remains.
- HRVST: `public/hrvst-usage.js` is the official collector (diff shows only the vendored header line). `scripts/hrvst-boot.mjs` starts it as app `scalvs` only when `HRVST_USAGE_URL` is an https `/v1/usage` URL; the variable is unset here, so nothing is sent and no production host is invented. `src/usage.js` queues `track`/`screen`/`feature` calls from `src/runner.js`, `src/forecaster.js` and `src/app.js` until the collector is up. Store rule 5 (consent gate) is still William's decision.
- Android gate (TECNO KM4, `14840705AJ005129`): `npx cap sync android` (from `mobile/`) OK. `gradlew assembleDebug testDebugUnitTest lintDebug` with the default network FAILED at `:app:checkDebugAarMetadata`: this sandbox cannot resolve `dl.google.com` (DNS "No such host"), so `play-services-ads` could not be listed. Re-run with `--offline` against the Gradle cache: BUILD SUCCESSFUL (GRADLE_EXIT 0, 235 tasks). Debug APK `install -r` Success, `app.scalvs` launched, pid 12982 after 15 s, `FATAL EXCEPTION` 0, `ANR in app.scalvs` 0. Re-run the online build on a machine with Google Maven access before release.
- Open ship items found this round (copy and UI decisions, not changed here because they alter shipped text or tiles): the Accounts screen copy says "Connections are simulated in this prototype" and the reset dialog says "Reset all prototype data?" (`src/i18n/catalogs.js`, `src/i18n/locales/*.json`); the FIRM suite shows "Coming soon" tags on tiles (`src/firm/firm-suite.js`). Each needs a product call before release.

Round 19 (3 Dec, 12h session): store-launch and Android verification, no product code changed.
- Checks: `npm test` 365/365 pass, `npm run check` syntax OK (71 files), `npm run build` `dist/` ready. `git fetch origin` succeeded (an earlier TLS failure was transient).
- Android gate (TECNO KM4, `14840705AJ005129`): `npx cap sync android` OK. `gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL, GRADLE_EXIT 0. Installed `app-debug.apk` with `adb install -r`, launched `app.scalvs` (pid 15251 alive after 15 s), logcat `FATAL EXCEPTION` 0, `ANR` 0.
- Store rules checked against the tree: rule 0 (Cognito) only in tests; rule 2 in-app Delete account (`src/views/earnings.js`, `src/account.js`, `api/account.js`) and `account/delete.html`; rule 3 `PrivacyInfo.xcprivacy`, `NSUserTrackingUsageDescription` and `docs/play-data-safety.md` present; AdMob UMP then ATT in `mobile/www/ads.js`.
- HRVST: `public/hrvst-usage.js` is identical to the official collector except the vendored header line. Hooks in `src/usage.js` (`track` from `src/runner.js`). Collection stays idle until `HRVST_USAGE_URL` is set. Store rule 5 (consent gate) is still William's decision; no collection was added or removed.
- Still open, needs William or another repo: the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`; the `id.cumuluscloud.app` redeploy (live build still has Cognito and no Apple credentials); Apple signing; the Play upload key; production AdMob units; the HRVST consent-gate decision.

Round 17 (3 Dec, 06:52 MSK, 12h session): verification and branch review, no product code changed.
- Checks: `npm test` 365/365 pass, `npm run check` syntax OK (71 files), `npm run build` `dist/` ready. Working tree clean; branch equal to `origin/feat/scalvs-12h-claude-build` before this entry.
- Android gate (TECNO KM4, `14840705AJ005129`): `npx cap sync android` OK (admob 8.3.0, app 8.1.2). `gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL, GRADLE_EXIT 0. Debug APK `install -r` Success, `app.scalvs` launched, pid 30414 after 15 s, `FATAL EXCEPTION` 0, `ANR in app.scalvs` 0, versionName 1.0.
- Remote feature branches reviewed: `feat/search-mention` (43116eb, "Infinitum Search in the Command Center", 1081 lines incl. a 724-line `api/search/search.mjs`) overlaps the existing `api/search.js` and touches `worker.js` and `dev-server.mjs`; not merged in this round because it needs a choice between the two search stacks. Its Amplitude commit (42d3b3c) is already covered: `Analytics.java` exists on this branch. `feat/stripe-billing` (2e13118) is a WIP save ("Save local work") and not finished; not merged. `feat/web-search`, `feat/veil-search`, `feat/veil-search-on`, `feat/cid-signin`, `feat/cumulus-id-sign-in` and `feat/icons-tm` are small or overlapping; not merged this round. `origin/feat/scalvs-build-2026-12-03` is 139 commits ahead of this branch and is the store-launch sibling William must choose between (see below).
- Still open, needs William or another repo: the `provider=google|apple` hint in `infinitum-nexus` `packages/cid` and the `id.cumuluscloud.app` redeploy; the HRVST consent-gate decision (store rule 5); production AdMob units; Apple signing (Team ID WBD4HHG5RP) and the Play upload key; which search stack and which store branch win.

Round 16 (3 Dec, 12h session): wired the sign-in screen to the one provider module. `src/views/earnings.js` (the sign-in prompt in Plans) now loads provider ids with `loadSignInProviders` and draws its hint with `signInHint(ids, appPlatform())`, so the iOS/macOS "no Google without Apple" rule applies on the real screen. `src/account.js` `socialProviders` delegates to the same fetch, so there is one copy of the logic. Guard: `tests/sign-in-wiring.test.js`. Checks: `npm test` 365/365, `npm run check` OK (71 files), `npm run build` OK; Android `cap sync`, `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL (GRADLE_EXIT 0); APK installed on device 14840705AJ005129, `app.scalvs` running, 0 `FATAL EXCEPTION`, 0 `ANR`. Store rule 0 re-checked (only tests name Cognito). HRVST collector re-checked: `public/hrvst-usage.js` matches the official file except the vendored header line; still idle until `HRVST_USAGE_URL` is set. Still open for William: the `provider=google|apple` hint in `infinitum-nexus` and the `id.cumuluscloud.app` redeploy, the HRVST consent-gate decision, production AdMob units, Apple signing and the Play upload key.

Round 15 (3 Dec, 12h session): brought `src/sign-in-providers.js` and its tests (`tests/sign-in-providers.test.js`, `tests/no-own-sign-in.test.js`) from `origin/feat/scalvs-build-2026-12-03`. The module only decides which social buttons and which hint sentence to show, from `GET <issuer>/api/auth/providers`; it is not yet wired into the sign-in screen (the screen change is next). Checks: `npm test` 362/362, `npm run check` OK (71 files), `npm run build` OK; Android `assembleDebug` and `testDebugUnitTest` BUILD SUCCESSFUL, APK installed and launched on device 14840705AJ005129 with no `FATAL EXCEPTION`.

Open for William (see `_WILLIAM-6H-QUEUE.md`): redeploy of id.cumuluscloud.app (Cognito still on the live build, Apple credentials), the HRVST consent-gate decision (STORE-LAUNCH-RULES section 5), and production AdMob units.

Done and verified on `feat/scalvs-12h-claude-build`:
- Clean build: `npm test` 345/345, `npm run check` (70 files), `npm run build` (`dist/`), `npm audit --omit=dev` 0 vulnerabilities.
- Android: `npx cap sync android`, then `assembleDebug` and `testDebugUnitTest` in `mobile/android`; debug APK installed and launched on the TECNO KM4 with no `FATAL EXCEPTION` (logged per round below).
- Store rule 0: no Amazon Cognito in shipped code (`tests/no-cognito.test.js`).
- Store rule 2: in-app Delete account (`DELETE /api/account`), public `/account/delete`.
- Store rule 3: `PrivacyInfo.xcprivacy`, `docs/play-data-safety.md`, `/app-privacy`. AdMob uses release units from `mobile/www/ads-config.js`; debug builds use Google TEST units.
- Store rule 4: `targetSdkVersion` 36, `ITSAppUsesNonExemptEncryption` set, iOS purpose strings present, Android permissions limited to INTERNET, network state, RECORD_AUDIO and MODIFY_AUDIO_SETTINGS.
- HRVST collector (`public/hrvst-usage.js`, app `scalvs`) stays idle until `HRVST_USAGE_URL` is set. No production host is set.
- CI: runners use `vars.CI_RUNNER || 'ubuntu-latest'`. `auto-deploy.yml` runs only by `workflow_dispatch`.
- Public API endpoints (AI, search, forecast, share, plugins) are public by design: rate-limited per IP (`API_LIMIT`) and free-allowance-capped; x402 gates agents. Account, sync, automations and connectors require a Cumulus ID token.

Needs William (not code, not merged or deployed here):
- Merge and deploy decisions for this branch. Also which store branch wins: this branch or `origin/feat/scalvs-build-2026-12-03`.
- Store rule 5: HRVST consent gate. Decision pending. Store builds need a disclosure and consent gate before review (see `docs/play-data-safety.md`).
- Store rule 1: the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, and the redeploy of `id.cumuluscloud.app` (the live build still offers Cognito and has no Apple credentials). Needs William's OK.
- Apple: signing and provisioning for TestFlight and App Store (Team ID `WBD4HHG5RP`).
- Google Play: developer account and upload key (kept out of git).
- AdMob production app and ad unit IDs. Until supplied, builds keep Google TEST IDs.

## 3 December 2026, thirteenth round (12-hour build, Europe/Moscow)

Audit and verification round. No product code gap was found that this branch can close alone, so no product code changed.
- Cognito (store rule 0): only `tests/no-cognito.test.js` and a test token fixture mention it. No shipped file offers it.
- HRVST: `public/hrvst-usage.js` is still the official collector (`diff` shows only the vendored header line against `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js`). It stays idle until `HRVST_USAGE_URL` is set. Store rule 5 (consent gate) is still William's decision.
- AdMob: the Android banner id escaping fix is in `MainActivity.java`; release units are the existing SCALVS ids in `mobile/www/ads-config.js`; debug builds use Google TEST units.
- Check: `npm test` 345/345, `npm run check` (70 files), `npm run build` OK. `npm audit` was not rerun this round.
- Android gate (TECNO KM4, `14840705AJ005129`): `cap sync android` run from `mobile/` (run from the repo root it fails with "android platform has not been added yet"). `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Debug APK installed (`adb install -r`), `app.scalvs` launched, pid present after 12 s, `FATAL EXCEPTION` count 0.
- Still open, needs William or another repo: store rule 1 `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, the `id.cumuluscloud.app` redeploy, Apple signing and provisioning, Google Play upload key, AdMob production units, and the store-rule 5 consent decision. All are listed in `_WILLIAM-6H-QUEUE.md`.

## 3 December 2026, eighth round (branch `feat/scalvs-12h-claude-build`, about 04:14 MSK)

Audit and verification. No product code changed this round: the store rules, AdMob and HRVST wiring from earlier rounds still hold.

- Store rule 0 (Cognito): `git grep -i cognito` finds only `tests/no-cognito.test.js`, the rejected-token case in `tests/scalvs-agent.test.js`, and this log.
- AdMob: Android banner id escaping (`MainActivity.java`) and existing SCALVS ids unchanged; debug builds use Google TEST units.
- HRVST: `public/hrvst-usage.js` still the official collector; collection idle until `HRVST_USAGE_URL` is set. Store consent gate (rule 5) still a William decision.
- Checks: `npm test` 345/345, `npm run check` OK (70 files), `npm run build` OK.
- Android gate (TECNO KM4, `14840705AJ005129`): `gradlew assembleDebug testDebugUnitTest` BUILD OK; `lintDebug` exit 0; debug APK installed, `app.scalvs` launched and still running after 12 s; 0 `FATAL EXCEPTION` in logcat.
- Still open and needs William, not code: direct Google/Apple buttons (Cumulus ID `provider` hint in `infinitum-nexus` `packages/cid`), redeploy of id.cumuluscloud.app, HRVST consent gate decision, AdMob production units for other apps.

## 3 December 2026, sixth round (branch `feat/scalvs-12h-claude-build`, about 05:13 MSK)

Round 11 (verification, HRVST hook, Android gate, store rules 0 to 4):
- Store rule 0 (Cognito): `git grep -i cognito` finds only `tests/no-cognito.test.js`, the rejection case in `tests/scalvs-agent.test.js` and this log. No code change.
- HRVST: `public/hrvst-usage.js` matches `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` apart from the vendored header line (`diff` confirmed). Hook in `scripts/hrvst-boot.mjs` (app `scalvs`, `HRVST_USAGE_URL` unset means idle; no host invented). No change.
- Store rules 2 to 4 (account deletion, privacy manifest, Play data safety, targetSdk) unchanged from round 10; tests still pass.
- Open and not code-only (listed in `_WILLIAM-6H-QUEUE.md`): direct Google and Apple buttons (`provider=` hint in `infinitum-nexus` `packages/cid`), redeploy of id.cumuluscloud.app, the sibling store-rule branch decision, the HRVST consent gate (store rule 5).
- Android gate: `npx cap sync android` OK; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Debug APK installed on TECNO KM4 (14840705AJ005129) with `install -r` (Success), `app.scalvs` launched, pid 23984 running after 15 s, `logcat -d` shows 0 `FATAL EXCEPTION` and 0 `ANR in`.

Check: `npm test` 345/345 pass; `npm run check` syntax OK (70 files); `npm run build` dist ready.

## 3 December 2026, fifth round (branch `feat/scalvs-12h-claude-build`, about 04:15 MSK)

Round 10 (verification, Android gate, store-rule audit):
- Store rule 0 (Cognito): no Cognito reference in shipped code outside tests; `tests/no-cognito.test.js` still guards it.
- Store rule 2 (account deletion): `DELETE /api/account`, Earnings > Account > Delete account, public `/account/delete` page; all present and tested (`tests/account.test.js`).
- Store rule 3/4: `PrivacyInfo.xcprivacy`, `ITSAppUsesNonExemptEncryption`, targetSdk 36, `docs/play-data-safety.md` present.
- AdMob: the Android banner id escaping is fixed in `MainActivity.java` (`\` then `'` escaped, so the JS string literal is valid). Existing SCALVS ids only; debug builds use Google TEST units.
- HRVST: official collector vendored, hook in `src/usage.js` / `src/app.js`, idle until `HRVST_USAGE_URL` is set. No change this round.
- Still open and not code-only: Cumulus ID `provider` hint for direct Google/Apple buttons (lives in infinitum-nexus `packages/cid`, not in this repo), ID server redeploy, and the HRVST consent gate decision. Each is listed in `_WILLIAM-6H-QUEUE.md`.
- Check: `npm test` 345/345 pass; `npm run check` syntax OK (70 files); `npm run build` dist ready; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on TECNO KM4 (14840705AJ005129), launched, pid 9246 running after 12 s, `FATAL EXCEPTION` count 0.

## 3 December 2026, fourth round (branch `feat/scalvs-12h-claude-build`)

Round 9 (verification and guard):
- Store rule 0 (Cognito): re-audited every shipped file type (web, mobile www, Android, iOS, docs, env examples). The only remaining mention is the test that proves a Cognito-issued token is rejected. New guard `tests/no-cognito.test.js` fails if any shipped file names Cognito.
- HRVST: `public/hrvst-usage.js` matches HRVST's `src/collector/hrvst-usage.js` byte for byte apart from the header line. Collection stays idle until `HRVST_USAGE_URL` is set. No change. Store review gate still applies (see round 7).
- AdMob: unchanged; existing app and ad unit ids only, debug builds keep Google TEST ids.
- Android gate on this round: `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on TECNO KM4 (14840705AJ005129), launched, still running after 12 s (pid present), `FATAL EXCEPTION` count 0.
- Open items that need William, not code: Cumulus ID `provider` hint for direct Google/Apple buttons and the ID server redeploy (Cognito still on the live server build, Apple credentials missing); Apple signing and provisioning; Play upload key; AdMob production units; the HRVST consent gate decision (STORE-LAUNCH-RULES section 5).

Check: `npm test` 343/343 before the guard test, `npm run check`, `npm run build`, `node --test tests/no-cognito.test.js` 2/2.

## 3 December 2026, third session (branch `feat/scalvs-12h-claude-build`)

Round 8 (3 Dec 2026, store rule 1): the sign-in prompt names Google and Apple only when the issuer's `GET /api/auth/providers` returns them ("Use your Cumulus ID, Google or Apple account."; nothing hard-coded, none shown if the call fails). `src/account.js` (`socialProviders`, `signInHint`, `issuerOrigin` follows the bar's `data-issuer` mirror), `src/views/earnings.js`, test in `tests/account.test.js`. Direct Google/Apple buttons still wait for the authorize `provider` hint in Cumulus ID. Check: `npm test` 343/343, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`.

Round 7 (3 Dec 2026, store launch rules, `STORE-LAUNCH-RULES.md`):

| Change | Where | Tests |
|---|---|---|
| In-app **Delete account** (Earnings, Account): `DELETE /api/account` with the Cumulus ID token and `{"confirm":"delete"}` erases the account's sync record (KV or the Durable Object, new `remove`), connector record (tokens, audit trail) and automations (list, webhook ids, run history); then the app clears `scalvs.*` local storage, resets, and signs out. Never touches another account. The Cumulus ID itself is closed at Cumulus ID (link shown) | `api/account.js` (new), `api/_sync-store.js`, `api/automations.js` (`deleteOwner`), `worker.js`, `dev-server.mjs`, `src/account.js` (new), `src/views/earnings.js` | `tests/account.test.js` (new) |
| Public pages: `/account/delete` (Play's deletion URL) and `/app-privacy` (app privacy policy, linked from the Account panel); the Chrome extension policy stays at `/privacy.html` | `account/delete.html`, `app-privacy.html`, `scripts/build-assets.mjs` | `tests/account.test.js`, `tests/privacy-no-analytics.test.js` |
| iOS: `PrivacyInfo.xcprivacy` (collected data, AdMob tracking and domains, required-reason APIs CA92.1, C617.1, 35F9.1, E174.1) in the App target; `DEVELOPMENT_TEAM = WBD4HHG5RP`; `UIRequiredDeviceCapabilities` arm64 (was armv7); App Tracking Transparency requested after the UMP form, before ads, only while undecided (denied: non-personalized ads still show) | `mobile/ios/App/App/PrivacyInfo.xcprivacy`, `App.xcodeproj`, `Info.plist`, `mobile/www/ads.js` | `tests/admob.test.js` |
| Android: `allowBackup="false"` (local app data is not backed up); targetSdk 36 and `bundleRelease` already met; `docs/play-data-safety.md` written to match the code | `AndroidManifest.xml`, `docs/play-data-safety.md` | `tests/admob.test.js` |

Sign-in stays the hosted Cumulus ID bar (Sign in, Create a Cumulus://ID; Google and Apple are on the Cumulus ID page). No app-local Google/Apple SDK login, and no direct Google/Apple buttons until the authorize `provider` hint exists in Cumulus ID. Not done, needs William: Sign in with Apple credentials on the Cumulus ID server, signing certificates and provisioning, Play upload key, AdMob production units beyond the ones already in `ads-config.js` (debug builds keep Google TEST ids).

**Store review gate (HRVST):** HRVST collection is idle in every build until `HRVST_USAGE_URL` is set. Any build that sets it needs a disclosure and consent gate before App Store (5.1.1/5.1.2) or Play (User Data policy) review, and ATT if usage is combined with other companies' data. HRVST code is unchanged. See `docs/play-data-safety.md`.

Check: `npm test` 342/342, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`.

Round 6 (3 Dec 2026, verification): no code gaps found on re-audit. Every unmerged `origin` branch is already in this branch, reviewed or deliberately left out (see below); no TODO/FIXME in product code. HRVST collector matches HRVST's current `src/collector/hrvst-usage.js` apart from the header line; AdMob wiring (existing ids, debug TEST units) unchanged. Check: `npm test` 334/334, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`.

Round 5 (3 Dec 2026, later): automations management API brought in from `feat/scalvs-build-2026-12-03` and re-done on this branch's automations code: `GET /api/automations/summary` (counts, no task text), `?status=failing|running`, `POST /api/automations/:id/duplicate` (copy, off, no webhook/history), `POST /api/automations/pause` and `/resume` (resume only brings back what pause-all switched off), `GET /api/automations/runs` (`automation`, `since`, `limit`), `DELETE` of all runs, one automation's runs, or one run, and each run records `ms`. Also cherry-picked: sync test that run history never enters the sync document, and Connectors one-step "writes off". API only, no UI change (`api/automations.js`, `tests/automations.test.js`). Check: `npm test` 334/334, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`. HRVST collector still matches HRVST's current collector apart from the header line; AdMob wiring unchanged and tested.

Round 4 (3 Dec 2026): tests for the connector security primitives that had none directly (`api/_vault.js` URL guard against private/local/credentialed hosts, AES-GCM seal/open, session cookie, single-use OAuth state; `api/_oauth.js` PKCE and token handling; `api/_mcp.js` Streamable HTTP client over JSON and CRLF SSE, paging, 401/403 sign-in rules) in `tests/vault-oauth-mcp.test.js`. Check: `npm test` 331/331, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`. HRVST collector still matches HRVST `74c41a1` apart from the header line.

Brought in from `feat/scalvs-build-2026-12-03` (cherry-picked, tests included): connector audit trail filters (connector, writes, origin, failed, since, grouped by run, summary, per-connector delete), failed browse runs still save their audit trail, and the `/actions`, `/compare`, `/explain`, `/checklist`, `/risks`, `/decide`, `/standup` skills. Its automation changes were hand-merged onto this branch's automations code: edit name/task/mode/cadence in place (Studio-scheduled ones refuse), three failed runs in a row switch an automation off with a `pausedReason` (switching on clears it), `GET /api/automations/:id`, `?status=active|paused`, and Run now refuses a run already in progress (`api/automations.js`, `tests/automations.test.js`; `npm test` 320/320, check, build and smoke OK). Check: `npm test` 314/314, `npm run check`, `npm run build`; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`.

| Change | Where | Tests |
|---|---|---|
| WhatsApp channel (OpenBot-style): approved numbers message the SCALVS.ai WhatsApp Business number and an agent answers (Cloud API). `GET` verification handshake, `X-Hub-Signature-256` checked, allowed numbers only (strangers get no reply), each message id once, acknowledged at once with the run in `waitUntil`; off until `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_ALLOWED_NUMBERS` are set. README has setup | `api/whatsapp.js` (new), `worker.js`, `dev-server.mjs` | `tests/whatsapp.test.js` (new) |
| Automations deliver results to an approved Telegram chat: `deliver: "telegram:<chat id>"` (only chats in `TELEGRAM_ALLOWED_CHATS`, only while the bot is set up; the id is never sent back) | `api/automations.js`, `api/telegram.js` | `tests/automations.test.js` |
| `/skills` in every chat channel (Telegram, Slack, Teams, Discord, WhatsApp): `/summarize <text>` runs with that skill, `/skills` lists them, `/plan@BotName` suffix handled, empty skill gets a hint, unknown `/word` is a normal task | `api/_channel.js` | `tests/telegram.test.js` |

Round check (3 Dec 2026, later): `npm test` 311/311, `npm run check`, `npm run build`, `npm run smoke` OK; `cap sync android`; `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected device, running after 12 s, no `FATAL EXCEPTION`. HRVST collector `public/hrvst-usage.js` still matches HRVST's current `src/collector/hrvst-usage.js` (apart from the header line).

Android test gate (before push; re-run after the channel `/skills` change: `npm test` 311/311, same Gradle results, APK running after 12 s, no FATAL EXCEPTION). Earlier run: `npm test` 304/304, `npm run check`, `npm run build`; `cap sync android`;
`gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (lint: no new issues). Debug APK
installed on the connected device (adb), launched, still running after 12 s, no `FATAL EXCEPTION` in
logcat; the Ads SDK read the manifest app id (AdMob wiring live).

## 2 December 2026, second session (branch `feat/scalvs-12h-claude-build`)

Start: `npm test` 247/247 (one sync test flaky), check, build, smoke and `wrangler deploy --dry-run` OK.
`origin/main` (squash of PR #38) merged in with no content change; every other remote branch is
already in this branch (patch-equivalent) or was reviewed below.

| Change | Where | Tests |
|---|---|---|
| AdMob on in both phone apps with the existing ids: debug builds serve Google's TEST units (`ca-app-pub-3940256099942544/...`), release builds the SCALVS.ai units already in `ads-config.js` | `mobile/android/app/build.gradle`, `SceneDelegate.swift`, `mobile/www/ads-config.js` | `tests/admob.test.js` (new) |
| AdMob flags reached the shell too late (Android injected them in `onCreate` before the page existed, iOS 0.4 s later), so `boot()` never saw them: now set at document start (Android `addDocumentStartJavaScript` for `https://localhost`, `evaluateJavascript` kept as fallback; iOS `WKUserScript` in `ScalvsBridgeViewController`) | `MainActivity.java`, `SceneDelegate.swift` | `tests/admob.test.js` |
| The plugin lays the banner over the bottom of the web view, which would hide the sticky composer: Android gives the WebView a bottom margin equal to the visible banner (`AdInset`), iOS matching content and viewport insets. No banner, no layout change | `AdInset.java` (new), `SceneDelegate.swift` | Android debug APK built locally |
| Automations: OpenBot-style event triggers. `POST /api/automations/:id/webhook` makes a secret URL (hash only stored; a new one replaces the old; `DELETE` or deleting the automation turns it off). `POST /api/automations/hook/:token` (≤ 8 KB) runs it with the body fenced off as data, without the account's connected apps, sharing Run now's cooldown, schedule unchanged, run marked `via: "event"`. API only | `api/automations.js` | `tests/automations.test.js` |
| Automations deliver each run's result (OpenBot-style channels): `{ deliver: url }` on create/update (null removes); Slack and Discord incoming webhooks get their own format, any other public https URL gets JSON. IP literals, localhost/internal names, credentials and ports refused; no redirects; 5 s timeout; the URL is never sent back (only kind and host); runs record `delivered` | `api/automations.js` | `tests/automations.test.js` |
| Code review fixes (medium, whole branch): event runs complete inside the request (waitUntil is cut off ~30 s after the response) and answer 200/502 with the result; webhooks survive the sign-in move into the account; Studio schedule removal drops the webhook ref; payload angle brackets escaped so the data fence can't be closed; the cron skips running automations and results are prepended to the current history (overlapping runs all kept); chunked bodies read as a stream and capped; iOS re-lays out when the banner is hidden or shown | `api/automations.js`, `SceneDelegate.swift` | `tests/automations.test.js` |
| Telegram channel: approved chats message a SCALVS.ai agent (web search, no connected apps) through a bot; off until `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and `TELEGRAM_ALLOWED_CHATS` are set; secret header checked, each update once, not x402-gated. README has setup | `api/telegram.js` (new), `worker.js`, `dev-server.mjs` | `tests/telegram.test.js` (new) |
| Slack channel: mention the bot or DM it and an agent answers in the thread; Events API signature and timestamp checked, allowed workspaces only, bots/edits ignored, retries and repeated event ids ignored, acknowledged at once (Slack's 3 s limit) with the run in `waitUntil`; shares `api/_channel.js` with Telegram | `api/slack-bot.js` (new), `api/_channel.js` (new) | `tests/slack-bot.test.js` (new) |
| Channel review fixes: chat channel webhooks skip the per-IP POST limit (all traffic comes from a few Telegram/Slack IPs); channel runs capped at 25 s with a "took too long" reply (waitUntil is cancelled ~30 s after the response); Telegram acknowledged at once like Slack; Slack `ok: false` replies logged; unlisted Telegram chats told once, not per message; long answers marked as cut, surrogate pairs never split | `worker.js`, `api/_channel.js`, `api/telegram.js`, `api/slack-bot.js` | `tests/telegram.test.js`, `tests/slack-bot.test.js` |
| HRVST usage collection with the official collector (vendored verbatim, app `scalvs`): starts with a Cumulus ID token; `app.open` + coarse platform, `view.<screen>`, `run.start`/`run.finish` (counts, mode, skill id, status only). Built from `HRVST_USAGE_URL` (https ending `/v1/usage`, else off); committed boot is the off stub, no host in git | `public/hrvst-usage.js`, `public/hrvst-boot.js`, `scripts/hrvst-boot.mjs`, `src/usage.js`, `src/app.js`, `src/runner.js`, `index.html`, `dev-server.mjs`, `scripts/build-assets.mjs` | `tests/hrvst.test.js` (new) |
| Discord channel: `/ask` in allowed servers runs a SCALVS.ai agent (web search, no connected apps). Ed25519 signature and timestamp checked (401 otherwise, as Discord's endpoint check requires), deferred at once and answered through the interaction webhook (no bot token in the Worker), each interaction once, `allowed_mentions` empty, 2000-character cut; `scripts/discord-register.mjs` registers the command | `api/discord-bot.js` (new), `scripts/discord-register.mjs` (new), `worker.js`, `dev-server.mjs` | `tests/discord-bot.test.js` (new) |
| HRVST collector re-vendored at HRVST `aad23b7`, then `704df99` (adds `assign()` for experiments; SCALVS does not call it yet) (event ids for server dedup, typed helpers, automatic error hashes and web vitals); SCALVS now sends `screen.view` through `screen()` and one `campaign.touch`; search queries deliberately not sent. Collector test compares with line endings normalised | `public/hrvst-usage.js`, `src/usage.js`, `src/app.js`, `scripts/hrvst-boot.mjs` | `tests/hrvst.test.js` |
| Microsoft Teams channel: mention or message the bot and a SCALVS.ai agent answers (see commit 3f1a163); off until configured | `api/teams-bot.js`, `worker.js`, `dev-server.mjs` | `tests/teams-bot.test.js` |
| HRVST collector re-vendored again (device queue kept per Cumulus ID account; `owner` passed from `src/usage.js`/`hrvst-boot`); matches HRVST's current `src/collector/hrvst-usage.js` byte for byte apart from the header line | `public/hrvst-usage.js` | `tests/hrvst.test.js` |
| HRVST `feature()` events (name only, no text): `search.mention` and `forecast.start` | `src/runner.js`, `src/forecaster.js` | `tests/hrvst.test.js` |
| Sync retry test waited a fixed 20 ms on real sealing work and flaked under load; it now waits on the outcome | `tests/sync.test.js` | 5/5 runs |
| Smoke test ignores the vendored Amplitude SDK's "Failed to fetch" when its host is unreachable | `scripts/smoke.mjs` | `npm run smoke` |

Checks: `npm test` 304/304, `npm run check`, `npm run build`, `npm run smoke`, `wrangler deploy --dry-run`;
Android debug APK built locally; Phone apps workflow on this branch (run 46840685425): Android and
iOS builds succeeded with the AdMob changes.

Play Console / App Store notes for William: with ads on, the Play Data safety form must declare the
advertising ID (Google Mobile Ads adds `AD_ID`), and App Store privacy must list ads data. AdMob's
consent form (UMP) is shown where required before any ad request.

## 2 December 2026 build session (Claude Code, branch `feat/scalvs-8h-claude-build`, merged as PR #38)

State at start: `npm test` 102/114 passing (missing `npm ci`, plus a Windows-only path bug in the
privacy test); `npm run check` and `npm run build` OK.

### Done

| Change | Where | Tests |
|---|---|---|
| Privacy test resolves the repo root with `fileURLToPath` (was `C:\C:\...` on Windows) | `tests/privacy-no-analytics.test.js` | passes on Windows |
| Cumulus ID verifier refetches the JWKS on an unknown `kid` (at most every 30 s), brought in from `cid-jwks-new-key` | `api/scalvs-agent.js` | `tests/scalvs-agent.test.js` |
| `@search <question>` in the Command Center: SCALVS Search streams a cited answer with numbered sources into the chat thread; Stop, Regenerate; no credits, never "verified". Ported from `feat/search-mention` onto main's existing streaming `/api/search` instead of adding its second engine | `src/mentions.js`, `src/runner.js`, `src/views/command.js` | `tests/search-mention.test.js` |
| Android: AdMob banner id quote escaping was a no-op (`"\'"` is a bare quote in Java) | `mobile/android/.../MainActivity.java` | — |
| Desktop: Cumulus ID sign-in (and Create a Cumulus ID) stays inside the window, so people come back signed in; host rules moved to `desktop/hosts.js` | `desktop/` | `tests/desktop.test.js` |
| CI: auto-deploy jobs use `vars.CI_RUNNER` like the other workflows | `.github/workflows/auto-deploy.yml` | — |
| Automations: Run now cooldown (429 + Retry-After for 60 s, counted from the start of a run), round-robin cron across owners, one broken owner can't stop the cron, results merged into the current list | `api/automations.js` | `tests/automations.test.js` (new) |
| OpenBot-style `/skills` in the composer: `/summarize`, `/brief`, `/email`, `/reply`, `/plan`, `/research`, `/swot`, `/review`, `/translate`, `/post`; `/skills` lists them. Server looks instructions up by id | `src/skills.js`, `api/run.js`, `src/views/command.js` | `tests/skills.test.js` |
| Tool loop: colliding connector/plug-in tool names get `_2`, `_3`... so the provider accepts the request | `api/run.js` | `tests/api.test.js` |
| Automations keep the `/skill` of the run they were made from (known ids only) | `src/grok.js`, `api/automations.js` | `tests/automations.test.js` |
| iOS build: `cap sync ios` regenerates `CapApp-SPM/Package.swift` without Amplitude-Swift 1.20.0, breaking `import AmplitudeSwift`; a `capacitor:sync:after` hook and a CI step put it back (idempotent) | `mobile/scripts/ios-amplitude-spm.mjs`, `mobile/package.json`, `.github/workflows/mobile.yml` | `tests/ios-amplitude-spm.test.js` |
| Cross-device sync for Cumulus ID accounts: agents, teams and the Context Vault saved to `/api/sync` (sealed in KV per cid, revisioned, 409 on conflict) and merged by item on every device (3-way against the last agreed copy; starter items not duplicated on first sign-in). Background only, no UI change | `api/sync.js`, `src/sync-doc.js`, `src/sync.js`, `src/app.js`, `src/store.js`, `worker.js` | `tests/sync.test.js` (new) |
| Automation API responses leave out server-side bookkeeping (`cid`, `fromBrowser`) | `api/automations.js` | `tests/automations.test.js` |
| Browser smoke test: `npm run smoke` serves the app, opens every screen in headless Chrome and runs one task, an Agent Studio edit, one forecast and one automation end to end in demo mode, failing on page errors, same-origin console errors, failed script loads or an empty screen; runs in CI (`playwright-core` only, no browser download) | `scripts/smoke.mjs` (new), `package.json`, `.github/workflows/ci.yml` | verified it fails on a broken import |
| Sync retries a failed save (offline, 429, server error) with backoff from 15 s to 5 min instead of waiting for the next edit; signed-out (401) is not retried | `src/sync.js` | `tests/sync.test.js` |
| Audit trail marks connector calls from scheduled automations as `via: "automation"` | `api/connectors.js` | `tests/connectors.test.js` |
| Third review fixes: runs/forecasts that only fell out of the sync budget stay on other devices (budget counted over local + server items); an oversized item is skipped, not allowed to stop the rest, and each run is capped near 24 KB; history only uses the room left under 256 KB (no 413 for large Studios); automations moved in from a signed-out browser get no connected apps until the person switches them on; forecast `progress` clamped (synced job data) | `src/sync-doc.js`, `src/sync.js`, `api/automations.js`, `src/views/forecast.js` | `tests/sync.test.js`, `tests/automations.test.js` |
| Scheduled automations of a signed-in account use that account's connected apps (same per-tool permissions, audited as `run`): the automation stores the verified cid (never from the body), and its internal `/api/run` request is marked in memory (`api/_internal.js`), so no outside request can claim an account | `api/_internal.js` (new), `api/_owner.js`, `api/automations.js` | `tests/automations.test.js` |
| Checked: Amplitude-Swift 1.20.0 `TrackingOptions` has no lat/lng or IDFA field (verified against the v1.20.0 source), so iOS already meets the mobile rule with city, DMA, region, IP and IDFV off; noted in `AmplitudeBoot.swift`. Android disables city, DMA, lat/lng and IP explicitly | `mobile/ios/App/App/AmplitudeBoot.swift` | source check |
| Cumulus://Cloud files as a live agent tool: list folders/files and read text files from the person's Drive with their own token (read-only, ≤256 KB, encrypted and binary files refused, ids validated). Off until `CUMULUS_DRIVE_URL` is set; Drive needs the `cumulus-cloud` audience on SCALVS tokens (not changed here) | `api/_drive.js` (new), `api/run.js` | `tests/drive.test.js` (new) |
| Forecast history follows the account: finished forecasts (≤10, ≤80 KB; job kept whole so the ReportAgent still works) with their chat; running and oversized ones stay on the device | `src/sync-doc.js`, `src/sync.js` | `tests/sync.test.js` |
| Run history follows the account: the newest finished runs (≤25, ≤96 KB, text only; same cut on every device and the server) sync and merge by id; running and private runs, older runs past the budget, and local-only detail (thinking, screenshots) stay on the device | `src/sync-doc.js`, `src/sync.js` | `tests/sync.test.js` |
| Second review fixes: scheduled-agent automations deduplicated by agent (on sign-in and in the agent route), editing an agent keeps its run hour, a browser hands its automations to an account only once. Agent automations show (and can be removed) under Automations, which covers deleting a scheduled agent while signed out | `api/automations.js`, `api/connectors.js` | `tests/automations.test.js`, `tests/connectors.test.js` |
| `CID_ISSUER` accepts several issuers; each token is verified against the issuer it names, unlisted issuers refused; ids from issuers after the first (e.g. the separate Russian realm `ru-id`) are namespaced by host so two realms' accounts never share data | `api/scalvs-agent.js` | `tests/scalvs-agent.test.js` |
| Connected apps follow the Cumulus ID: connector requests and agent runs that carry the access token use the account's record (OAuth sign-ins started while signed in land there too); after review, a browser's signed-out connections are never moved into an account (on a shared computer they could be another person's tokens); an expired token gets 401 / no tools rather than the browser's record | `api/_owner.js` (new), `api/connectors.js`, `src/views/connect.js`, `src/runner.js` | `tests/connectors.test.js` |
| Agent Studio schedules run: an agent set to hourly/daily/weekly gets one server automation (standing task: carry out its instructions and report what changed), kept in step on save, removed on "On demand" or delete; automations keep the live Web search tool | `api/automations.js`, `src/agent-schedule.js` (new), `src/views/studio.js` | `tests/automations.test.js`; browser check on the dev server |
| OpenClaw e2e workflow: the first SCALVS call prefills OpenClaw's ~13.5k-token prompt cold on the CPU runner (204 s when it passed, over 300 s when it failed); per-call limit raised to 540 s | `.github/workflows/openclaw-e2e.yml` | CI |
| Connector runs save only their own changes (refreshed tokens, a sign-in error, audit entries) onto the latest record; before, the copy loaded at the start of a run was written back whole, so turning a write tool off, disconnecting, or clearing the audit trail during a long run was undone when it ended | `api/connectors.js` | `tests/connectors.test.js` |
| Sync and automations fixes from an independent review: a different account signing in on a shared browser gets its own copy instead of merging the previous person's items into theirs; 409 merges use the state at that moment (edits made during a save are kept); random versions plus a record epoch so a lost or restarted server record can't pass for the device's last copy; moving browser automations into a full account keeps the ones that don't fit. Then: a `SYNC_RECORD` Durable Object per account (new SQLite class, `wrangler.jsonc` migration `v1-sync-record`) does the version check and write in one step, closing the KV race; KV stays as the fallback without the binding; a record sealed with an old `CONNECT_SECRET` is replaced by the next save. | `api/sync.js`, `api/_sync-store.js`, `worker.js`, `wrangler.jsonc`, `src/sync.js`, `src/store.js`, `src/app.js`, `api/automations.js` | `tests/sync.test.js`, `tests/automations.test.js` |
| Agents with the Studio's "Web search" tool search the live web (real `web_search` tool in the run loop) instead of a simulated tool; it is no longer listed as simulated in the prompt | `api/run.js` | `tests/api.test.js` |
| OpenBot-style audit trail: each connector tool call an agent makes (time, connector, tool, write or read, ok, run or browse; no arguments or output) kept with the sealed visitor record, newest 200; `GET`/`DELETE /api/connectors/audit` | `api/connectors.js`, `api/run.js` | `tests/connectors.test.js` |
| Automations follow the Cumulus ID: signed-in requests are owned by the cid (all devices), the browser's cookie-owned automations move over once, an expired token gets 401 instead of the empty cookie list; sync saves on tab close use `keepalive` | `api/automations.js`, `src/views/automations.js`, `src/grok.js`, `src/sync.js` | `tests/automations.test.js` |
| Lockfiles: Dependabot glob 14.0.7 and minimatch 11.0.10 brought in; `npm audit fix` (no `--force`) clears cross-spawn (critical) in desktop and mobile and moves tar to 7.5.24 and @trapezedev/project to 7.1.13. Left: tar `<=8.0.1` advisories (high; only fixed by a major) and wrangler's dev-only `ws`/miniflare | `desktop/package-lock.json`, `mobile/package-lock.json` | `npm ls` clean |

| Russia mirror: Stop / closed tab cancels the upstream fetch (the model run stops); optional `MIRROR_KEY` lets the Worker rate-limit each mirror visitor instead of the mirror as one IP (`MIRROR_XFF_HOPS` behind a load balancer) | `mirror/cloudrun/server.mjs`, `worker.js` | `tests/mirror.test.js` (new) |

Code review (medium, whole branch) found and this session fixed: the desktop sign-in change had
only reached the popup handler (now `will-navigate`/`will-redirect`, popups scalvs.app-only, child
windows guarded); unknown `/word` tasks were refused (now sent as normal tasks); parallel "Run now"
requests could all pass the cooldown; a cron tick could overwrite a delete made mid-run; removing
owners from the cron index could lose a new automation under stale KV reads; the cron cursor was a
position; `@search` dropped CRLF-framed or unterminated final events.

Browser smoke test (dev server, demo mode): `/skills`, unknown `/name`, empty `/swot`,
`/summarize ...` (runs Atlas with the skill), and `@search ...` (fails cleanly with "Search needs a
model" when none is configured) all behave as intended; no layout change.

Amplitude audit: web (Browser SDK, page views + sessions only, IP off, remote config and
diagnostics off, skipped inside the native apps), Android (analytics-android 1.37.1, sessions,
lifecycles and screen views; IP, city, DMA, lat/lng and ad ids off) and iOS (Amplitude-Swift
1.20.0) match the standing rule.

### Branches reviewed

- Brought in: `cid-jwks-new-key` (cherry-pick), `feat/search-mention` (re-implemented on main's search).
- Already in main: `feat/web-search`, `feat/veil-search`, `feat/veil-search-on`, `feat/cumulus-id-sign-in`, `feat/i18n`, `cursor/geo-dat-datasets-d674`, `feat/admob`, `feat/x402`, `feat/langfuse`, `feat/exa-search`, `feat/amplitude`, and the 0-ahead branches.
- Open PRs: Dependabot #36/#37 (glob, minimatch in `/mobile`) are already in this branch's lockfile; #1 (`cursor/google-free-integrations-bcf2`) is not brought in because it changes `src/styles.css` and the views (UI changes) and predates the current runner and store.
- Not brought in: `feat/stripe-billing` (a "save local work" snapshot of an older billing client; it would drop `geoRouting` from the store and regress the newer `src/billing.js`), `save/feat-search-mention-2026-11-28` (stash snapshot of the same @search work), `fix/demo-forecast-wait` (only deletes a comment).

### OpenBot features (CopilotKit/OpenBot, MIT) and SCALVS equivalents

| OpenBot | SCALVS.ai |
|---|---|
| Bots with instructions, memory, approvals | Agent Studio agents, Context Vault, approval gates |
| Multi-agent handoff | Teams run in sequence |
| Skills invoked with `/` | **Added this session** (`src/skills.js`) |
| Routines (15-minute minimum) | Automations on the 15-minute cron |
| MCP and app connectors | Connectors (remote MCP + built-in adapters) |
| Allow/deny policy, approvals for sensitive actions | Per-tool permissions enforced server-side (writes off by default) |
| Web research providers | SCALVS Search, DeepSearch mode, `@search` |
| Routines started by an event (webhook) | **Added** (second session): automation webhooks |
| Channels (Slack, Telegram and others) | Results delivered to Slack/Discord/any webhook; Telegram, Slack and Discord chat channels (second session). Microsoft Teams too (second session); WhatsApp (third session) |

Not yet: OpenBot's per-person browser computer with human takeover, shell workspace, CEL policy
language. (Audit trail, event triggers and delivery: API only.)

### Open items (need William or another repo)

- Russia without VPN (checked live on 2 December 2026): the `ru.id.cumuluscloud.app` mirror's OIDC
  discovery reports the main issuer (`https://id.cumuluscloud.app/realms/cumulus`), so its tokens
  already verify here with no change. But it also advertises `id.cumuluscloud.app` as the
  authorization endpoint, so a sign-in started through the mirror still sends the browser to the US
  host. That is a Cumulus ID setting (the mirror's frontend URL), not SCALVS code. The separate
  Russian realm `ru-id.cumuluscloud.app` has its own accounts; it can be added to `CID_ISSUER`
  (its ids are namespaced, so they never mix with the main realm's) once it has a `scalvs` client.

### Checks

`npm test` (247), `npm run smoke`, `npm run check`, `npm run build` and `wrangler deploy --dry-run` pass locally and
in the new `CI` workflow (`.github/workflows/ci.yml`, pull requests and main; Node 22).

Packaging, run by hand on this branch on 2 December 2026 (PR #38, not merged):
- Re-run after the sync, connector, automation and Drive work: Phone apps run 46818082368 (Android,
  iOS) and Desktop apps run 46818077457 (Windows, macOS, Linux) all succeeded.
- Phone apps (run 46802684270): Android and iOS simulator builds succeeded, iOS including the
  Amplitude-Swift re-add after `cap sync`.
- Desktop apps (run 46802689033): Windows, macOS and Linux builds succeeded.

## 3 December 2026 build session (Claude Code, branch `feat/scalvs-12h-claude-build`)

State at start (HEAD 26dbaff, same as origin): `npm test` 345/345, `npm run check` (70 files) and `npm run build` OK.

Audit against the 3 December brief. These were already in place and were checked in code, not re-done:

| Item | Where | Check |
|---|---|---|
| No Amazon Cognito in shipped code, assets, native projects or docs (store rule 0) | whole repo | grep finds it only in `tests/no-cognito.test.js` and a test that rejects a Cognito issuer |
| Sign-in is Cumulus ID; Google and Apple shown only when `GET <issuer>/api/auth/providers` returns them (never hard-coded) | `src/account.js` | `tests/account.test.js` |
| In-app account deletion, and a public `/account/delete` page | `src/account.js`, `api/account.js`, `account/delete.html` | `tests/account.test.js` |
| iOS `PrivacyInfo.xcprivacy`: tracking only for AdMob, after ATT; collected data matches `docs/play-data-safety.md` | `mobile/ios/App/App/PrivacyInfo.xcprivacy` | by reading |
| `NSUserTrackingUsageDescription`, `ITSAppUsesNonExemptEncryption` = false, `GADApplicationIdentifier` | `mobile/ios/App/App/Info.plist` | by reading |
| AdMob: release banners are the SCALVS.ai units from `mobile/www/ads-config.js`; debug builds use Google TEST units; UMP consent (`requestConsentInfo` / `showConsentForm`) runs before any ad request; ATT is requested on iOS after consent, and declined means non-personalized ads | `mobile/www/ads.js`, `mobile/android/.../MainActivity.java`, `mobile/ios/App/App/SceneDelegate.swift` | by reading |
| Android banner id quoting (`'` escaped, `\` doubled before the JS string is built) | `MainActivity.java` | fixed in the 2 December session |
| HRVST collector: `public/hrvst-usage.js` is the official `src/collector/hrvst-usage.js` (only the header line differs) | `public/hrvst-usage.js`, `scripts/hrvst-boot.mjs`, `src/usage.js` | `tests/hrvst.test.js` |
| HRVST endpoint: `HRVST_USAGE_URL`, https and ending in `/v1/usage`; unset means nothing is sent. No production host is invented | `scripts/hrvst-boot.mjs` | `tests/hrvst.test.js` |
| Android: targetSdk 36 (store rule needs 35+), minSdk 24; permissions INTERNET, ACCESS_NETWORK_STATE, RECORD_AUDIO (used by SpeechRecognition in `src/grok.js`), MODIFY_AUDIO_SETTINGS | `mobile/android/variables.gradle`, `AndroidManifest.xml` | by reading |

Content security policy: the product has none. The only CSP is in `desktop/offline.html`, and no HRVST origin is configured, so no `connect-src` entry was added.

### Android test gate (this round)

- `npx cap sync android` (mobile): OK, admob 8.3.0 and app 8.1.2 detected.
- `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest`: BUILD SUCCESSFUL in 1m 11s.
- Device TECNO KM4 (adb serial 14840705AJ005129): `app-debug.apk` installed (`adb install -r`), `app.scalvs` launched, process still running after 20 s. `adb logcat -d` shows no `FATAL EXCEPTION` and no `ANR in`.

### HRVST consent gate (store rule §5, not changed)

HRVST collection stays always on and no new no-consent collection was added. Any store-distributed build needs a consent gate before review: the Android and iOS phone apps (`mobile/`), and any desktop build sent through a store. The web app is not store-reviewed.

### Open items

- Store rule 1: direct Google and Apple buttons need the Cumulus ID `provider=` hint in `infinitum-nexus` (outside this repo). The sign-in screen names them only when the issuer offers them.
- AdMob: SCALVS already uses its own production app and ad unit IDs in the repo. The other apps still need their own AdMob units.
- Logged for William in `_WILLIAM-6H-QUEUE.md`.

### 3 December 2026, 12-hour window (verification round, Claude Code)

Re-audited the 12-hour brief and STORE-LAUNCH-RULES.md against HEAD 11a66e9. No code gap was found, so no product code changed in this round.

| Item | State | Check |
|---|---|---|
| Store rule 0: no Cognito in shipped code, COGNITO_* settings or docs | Done (only tests that prove a Cognito token or issuer is rejected) | `git grep -i cognito` finds only `tests/no-cognito.test.js` and `tests/scalvs-agent.test.js` |
| AdMob wiring and Android banner quoting | Done (`MainActivity.java` escapes `\` and `'`; release units from `ads-config.js`; debug TEST units) | `tests/admob.test.js` |
| HRVST collector (app `scalvs`) | Done. `public/hrvst-usage.js` matches the official `src/collector/hrvst-usage.js` except the header line. `enable()` runs on init when a Cumulus ID token is present, with no UI. Endpoint from `HRVST_USAGE_URL` only; unset means idle | `tests/hrvst.test.js` |
| Store rules 2–4 (account deletion, privacy disclosures, platform requirements) | Done as in the 3 December audit above | `tests/account.test.js`, `tests/ios-amplitude-spm.test.js` |
| Store rule 1: direct Google and Apple buttons | Still open. Needs the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, a different repo. Not changed here (see `_WILLIAM-6H-QUEUE.md`) | — |
| Store rule 5: HRVST consent gate | Decision pending from William. HRVST code not changed; store builds need the gate before review | `docs/play-data-safety.md` |

Checks run on this round:
- `npm test`: 345/345 pass.
- `npm run check`: syntax OK, 70 files.
- `npm run build`: `dist/` ready.
- `npm run smoke`: 7 screens OK.
- Android: `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL (`EXIT=0`).
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, process running after 20 s (pid 15633). `adb logcat -d` shows 0 `FATAL EXCEPTION` and 0 `ANR in`.

### 3 December 2026, 12-hour session (round after 139c1cd, Claude Code)

No product code changed in this round. Baseline re-checked against HEAD 139c1cd:

- `npm test`: 345/345 pass. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- HRVST: `public/hrvst-usage.js` still matches the official `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` except the vendored header line (`diff` shows only that line).
- Cognito: `git grep -i cognito` finds only `tests/no-cognito.test.js` and `tests/scalvs-agent.test.js`.
- Store rules 2–4 spot checks: `PrivacyInfo.xcprivacy` declares tracking only for AdMob; `Info.plist` has the microphone, camera, photo-library and ATT purpose strings, `ITSAppUsesNonExemptEncryption`, and `GADApplicationIdentifier`.

Android test gate (this round):
- `npx cap sync android` (mobile): OK.
- `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL (`EXIT=0`).
- Device TECNO KM4 (adb serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, process running after 20 s (pid 18055). `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`. The device reported no network connection during the run, so the check covers launch and stability only.

Still open (not changed here):
- Store rule 1, direct Google and Apple buttons: needs the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`. That repo is checked out on another branch (`feat/fabric-teams-clips`) and is shared with other sessions, so it was not edited from this round. Logged for William in `_WILLIAM-6H-QUEUE.md`.
- Store rule 5, HRVST consent gate: decision pending from William. HRVST collection is unchanged. Store builds (the Android and iOS phone apps) need a consent gate before review.
- Redeploying id.cumuluscloud.app (Apple credentials, removing the Cognito build) needs William's OK.

### 3 December 2026, 12-hour session (round after 069a232, Claude Code, Haiku 5.5)

Sibling branch check: `origin/feat/scalvs-build-2026-12-03` (another session, commits from 02:41 to 02:44 +0200 on 3 Dec) holds about 20 store-rule commits this branch does not have: `src/sign-in-providers.js` (provider gate for Google and Apple, store rule 1), `src/tool-policy.js` and `src/store-payments.js` (store rules 2 and 4), the server side of account deletion, `account-delete.html`, `docs/play-data-safety.md`, the iOS `PrivacyInfo.xcprivacy` change and the Apple Team ID. A trial merge into this branch gave 17 conflicting hunks in 15 files, most in `api/automations.js`, `worker.js` and `api/connectors.js`, where both sides built the same features in parallel. Resolving them means choosing between two implementations, so the merge was aborted (`git merge --abort`, tree clean) and nothing from that branch was brought in this round. Decision needed: which branch becomes the store-launch line. Logged in `_WILLIAM-6H-QUEUE.md`.

Checks on HEAD (this round, no product code changed):
- `npm test`: 345/345 pass.
- `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- Cognito: only `tests/no-cognito.test.js` and the rejection case in `tests/scalvs-agent.test.js` (store rule 0 unchanged).
- Android: `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL (`EXIT=0`).
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 22377 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`.

Still open, unchanged from earlier rounds: store rule 1 provider hint (other repo `infinitum-nexus`), Cumulus ID server redeploy (needs William's OK), HRVST consent gate (store rule 5, William's decision), AdMob production units.

### 3 December 2026, 12-hour window (seventh round, Claude Code, Haiku 5.5)

Re-audited the brief and STORE-LAUNCH-RULES.md against HEAD 83feefa. No code gap that this session can close without a decision from William or a change in another repo, so no product code changed.

Checks on this round:
- `npm test`: 345/345 pass. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- Cognito: `git grep -i cognito` (excluding PROGRESS.md) finds only `tests/no-cognito.test.js` and the rejected-token case in `tests/scalvs-agent.test.js`.
- AdMob: release banners from `mobile/www/ads-config.js`; debug builds use Google TEST units. Store artifacts present: `account/delete.html`, `docs/play-data-safety.md`.
- Android test gate: `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL (`EXIT=0`, tasks up to date).
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 26308 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`.

Still open, unchanged (decisions for William, see `_WILLIAM-6H-QUEUE.md`):
- Store rule 1: direct Google and Apple buttons need the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`. The sign-in screen names only the providers the issuer returns.
- Store rule 5: HRVST consent gate. HRVST collection is unchanged; store builds need the gate before review.
- Two store-launch branches (`feat/scalvs-12h-claude-build` and `origin/feat/scalvs-build-2026-12-03`) still need a decision on which one is the store line.
- Redeploying id.cumuluscloud.app and the AdMob production units for other apps need William's OK or supply.

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

### 3 December 2026, ninth round of the 12-hour window (Claude Code, Haiku 5.5)

Re-audited the brief, STORE-LAUNCH-RULES.md and the `_WILLIAM-6H-QUEUE.md` entries against HEAD 7eaa61a. No product code gap that this session can close alone, so no product code changed in this round.

- AdMob: release banners from `mobile/www/ads-config.js`, debug builds use Google TEST units. Unchanged.
- HRVST: collector `public/hrvst-usage.js` unchanged, app id `scalvs`, `HRVST_USAGE_URL` unset means idle. Store rule 5 says keep HRVST code as is, so no further tracking was added.
- Cognito: `git grep -i cognito` finds only `tests/no-cognito.test.js` and the rejected-token case in `tests/scalvs-agent.test.js`.
- Store rules 2–4: account deletion page and control, `PrivacyInfo.xcprivacy`, `ITSAppUsesNonExemptEncryption`, `GADApplicationIdentifier`, `NSUserTrackingUsageDescription`, and `allowBackup="false"` in the Android manifest are present.

Checks on this round:
- `npm test`: 345/345 pass. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- Android test gate: `npx cap sync android` (mobile) OK, admob 8.3.0 and app 8.1.2 detected. `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL (`EXIT=0`).
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 7298 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`. The device reported no network connection, so the check covers launch and stability only.

Still open (decisions or other repos, unchanged):
- Store rule 1: direct Google and Apple buttons need the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`. The sign-in screen names only the providers the issuer returns. The live ID server was redeployed by another session (see the queue), which still needs the hint for direct buttons.
- Store rule 5: HRVST consent gate, William's decision (a) add a gate or (b) leave HRVST out of store builds.
- Two store-launch branches (`feat/scalvs-12h-claude-build` and `origin/feat/scalvs-build-2026-12-03`) still need a decision on which one is the store line.
- AdMob production app and ad unit IDs, Google Play developer account and upload key: William to supply. Builds keep Google TEST IDs until then.

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

### 3 December 2026, 12-hour window (tenth round, Claude Code, Haiku 5.5)

Changes this round:
- `tests/no-cognito.test.js` was failing: the untracked `RELEASE-NOTES.md` named the removed Amazon sign-in option. The release notes now describe it without the name, and the file is committed (it was untracked before). Store rule 0 is unchanged; no product code names Cognito.
- `.github/workflows/auto-deploy.yml`: removed the `schedule` cron (every 30 minutes). Idle scheduled checks burn CI minutes, and deploys are William's call. The workflow now runs only by `workflow_dispatch`. Its gate still refuses to deploy unless `CLOUDFLARE_API_TOKEN` is set and CI is green.
- `RELEASE-NOTES.md` known-limits entry updated to match.

Checks on this round:
- `npm test`: 345/345 pass (after the notes fix; it was 344/345 before).
- `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- `npm audit --omit=dev`: 0 vulnerabilities.
- Android gate: `npx cap sync android` (mobile) OK, admob 8.3.0 and app 8.1.2. `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL. Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 14839 running after 20 s, `adb logcat -d` shows 0 `FATAL EXCEPTION` and 0 `ANR in`.

Still open (unchanged, decisions or other repos):
- Store rule 1: direct Google and Apple buttons need the `provider=google|apple` hint in `infinitum-nexus` `packages/cid`.
- Store rule 5: HRVST consent gate, William's decision.
- Which store-launch branch wins: `feat/scalvs-12h-claude-build` or `origin/feat/scalvs-build-2026-12-03`.
- AdMob production units, Google Play upload key: William to supply. Builds keep Google TEST IDs.

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

Clean checkout (tenth round, `git archive` of 9460721 into an empty folder): `npm ci` OK, `npm run check` OK (70 files), `npm test` 344 pass, 0 fail, 1 skipped (`tests/hrvst.test.js` skips when the sibling HRVST worktree is not on the machine, by design), `npm run build` OK.

### 3 December 2026, 12-hour window (eleventh round, Claude Code, Haiku 5.5)

Changes this round:
- `PROGRESS.md`: added the "Ship checklist" section at the top (done and verified, and what still needs William). The brief asked for it, and it was missing.

Checks on this round:
- `npm test`: 345/345 pass. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready. `npm audit --omit=dev`: 0 vulnerabilities.
- Android gate: `npx cap sync android` (mobile) OK. `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest` in `mobile/android`: BUILD SUCCESSFUL, `GRADLE_EXIT=0`. Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 17866 running after 25 s, `adb logcat -d` shows 0 `FATAL EXCEPTION` and 0 `ANR in app.scalvs`.

Audit notes (no code change):
- Public API routes (`/api/forecast`, `/api/search`, `/api/grok` imagine/share, `/api/plugins`, `/api/run`) have no Cumulus ID check by design. They are free for people on scalvs.app, rate-limited per IP through `API_LIMIT`, and capped by the free allowance. Agents pay per request through x402. Account, sync, automations and connectors require a Cumulus ID token. Channel webhooks check their own secrets.

Still open (unchanged, decisions or other repos):
- Store rule 1: `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, and the `id.cumuluscloud.app` redeploy (needs William's OK).
- Store rule 5: HRVST consent gate, William's decision.
- Which store-launch branch wins: this branch or `origin/feat/scalvs-build-2026-12-03`.
- AdMob production units, Google Play upload key, Apple signing: William to supply. Builds keep Google TEST IDs.

### 3 December 2026, 12-hour window (twelfth round, Claude Code, Haiku 5.5)

Changes this round: none to product code. Every item in the brief was checked against HEAD 72e8f81 and is already in place from earlier rounds:
- Store rule 0 (Cognito): `git grep -i cognito` finds only `tests/no-cognito.test.js` and the rejected-token case in `tests/scalvs-agent.test.js`. No sign-in path, provider entry, COGNITO_* setting or SDK dependency remains.
- Store rule 1: sign-in names Google and Apple only when `GET <issuer>/api/auth/providers` returns them (`src/account.js`). Direct Google and Apple buttons still need the `provider=google|apple` hint in `infinitum-nexus` `packages/cid` (another repo).
- Store rules 2–4: in-app Delete account, `account/delete.html`, `PrivacyInfo.xcprivacy`, `docs/play-data-safety.md`, UMP consent in `mobile/www/ads.js`, Android `targetSdk` and `allowBackup="false"`.
- AdMob: the Android banner id escaping fix (round 2) is in place. Release units are the existing SCALVS ids in `mobile/www/ads-config.js`; debug builds use Google TEST units. No new ids were invented.
- HRVST: `public/hrvst-usage.js` matches `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` apart from the vendored header line (`cmp` / `diff`, checked this round). The hook stays idle until `HRVST_USAGE_URL` is set. No production host, secret or CSP `connect-src` entry was added, because no HRVST origin is configured. Store rule 5 (consent gate) is still William's decision.

Checks on this round:
- `npm test`: 345/345 pass, 0 fail, 0 skipped. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready.
- Android gate: `npx cap sync android` (mobile) OK. `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest lintDebug` in `mobile/android`: BUILD SUCCESSFUL, `GRADLE_EXIT=0`.
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 20111 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`.

Still open (unchanged; already in `_WILLIAM-6H-QUEUE.md`):
- HRVST consent gate for store builds (rule 5), William's decision.
- Production AdMob app and ad unit ids, Android upload keystore (CI secret names or path), Apple signing: William to supply. Builds keep Google TEST ids.
- `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, and the `id.cumuluscloud.app` redeploy (needs William's OK).
- Which store-launch branch wins: this branch or `origin/feat/scalvs-build-2026-12-03`.

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

### 3 December 2026, 12-hour window (fourteenth round, Claude Code, Haiku 5.5)

Changes this round: none to product code. The brief's open items were re-checked against HEAD 0f713d9:
- Store rule 0 (Cognito): `git grep -i cognito` finds only `tests/no-cognito.test.js` and the rejected-token case in `tests/scalvs-agent.test.js`.
- Store rule 1: direct Google and Apple buttons still need the `provider=google|apple` hint in `infinitum-nexus` `packages/cid` (another repo) and the ID server redeploy (needs William's OK). Nothing in this repo can close them.
- Store rule 5: HRVST consent gate is William's decision. Collector unchanged, still idle until `HRVST_USAGE_URL` is set.
- AdMob, Apple signing, Play upload key and production ad units: William to supply. Builds keep Google TEST ids.

Checks on this round:
- `npm test`: 345/345 pass, 0 fail, 0 skipped. `npm run check`: syntax OK, 70 files. `npm run build`: `dist/` ready. `npm audit --omit=dev`: 0 vulnerabilities.
- Android gate: `npx cap sync android` (mobile) OK, admob 8.3.0 and app 8.1.2. `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest lintDebug` in `mobile/android`: BUILD SUCCESSFUL, `GRADLE_EXIT=0`.
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 24579 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`.

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

### 3 December 2026, 12-hour window (fifteenth round, Claude Code, Haiku 5.5)

Changes this round: none to product code. Re-verified HEAD 6ea1b4c; nothing in the brief's open list could be closed from this repo without a decision or credential from William.
- Store rule 0 (Cognito): `git ls-files | xargs grep -i cognito` finds only `tests/no-cognito.test.js`, `tests/no-own-sign-in.test.js`, `tests/sign-in-providers.test.js` and the rejected-token case in `tests/scalvs-agent.test.js`. No shipped sign-in path, provider entry, setting or dependency remains.
- HRVST: `public/hrvst-usage.js` is the official collector, `public/hrvst-boot.js` is generated by `scripts/hrvst-boot.mjs`, and it stays idle until `HRVST_USAGE_URL` is set. No production host or CSP entry was invented.
- CI: every Linux job uses `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}`; workflows have `concurrency` blocks and no schedule triggers.

Checks on this round:
- `npm test`: 365/365 pass, 0 fail. `npm run check`: syntax OK, 71 files. `npm run build`: `dist/` ready.
- `npx cap sync android` (mobile): OK.
- Android gate: `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest lintDebug` in `mobile/android`: BUILD SUCCESSFUL, `GRADLE_EXIT=0`.
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 3515 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in`.

Still open (needs William; see `_WILLIAM-6H-QUEUE.md`):
- HRVST consent gate for store builds (store rule 5), William's decision.
- Production AdMob app and ad unit ids, Google Play upload key, Apple signing: William to supply. Builds keep Google TEST ids.
- `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, and the `id.cumuluscloud.app` redeploy (needs William's OK).

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>

### 4 December 2026, round (Claude Code, Haiku 5.5)

Changes this round:
- Committed the agent eval harness (`src/eval.js`, `scripts/eval.mjs`, `evals/sample-cases.json`, `tests/eval.test.js`, `npm run eval`) as `1302739`. Pure rubric scoring, no network or model calls.

Checks on this round:
- `npm test`: 375/375 pass, 0 fail. `npm run check`: exit 0. `npm run build`: `dist/` ready.
- Android gate: `./gradlew.bat --no-daemon assembleDebug testDebugUnitTest lintDebug` in `mobile/android`: BUILD SUCCESSFUL, exit 0.
- Device TECNO KM4 (serial 14840705AJ005129): `app-debug.apk` installed (`Success`), `app.scalvs` launched, pid 30997 running after 20 s. `adb logcat -d`: 0 `FATAL EXCEPTION`, 0 `ANR in app.scalvs`.

Already in place (verified, no change this round):
- HRVST: `public/hrvst-usage.js` is the official collector, hooked through `src/usage.js` and `src/runner.js`. Idle until `HRVST_USAGE_URL` is set. No production host invented.
- Cognito: no shipped sign-in path, provider entry, setting or dependency remains.

Still open (needs William; see `_WILLIAM-6H-QUEUE.md`):
- HRVST consent gate for store builds (store rule 5), William's decision.
- Production AdMob ids, Google Play upload key, Apple signing: William to supply. Builds keep Google TEST ids.
- `provider=google|apple` hint in `infinitum-nexus` `packages/cid`, and the `id.cumuluscloud.app` redeploy (needs William's OK).

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>
