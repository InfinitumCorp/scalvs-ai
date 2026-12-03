# SCALVS.ai release notes

Times are Europe/Moscow. Version 0.1.0 (web and worker, `package.json`), 1.0 (mobile shells, `mobile/package.json`, Android `versionName "1.0"` / `versionCode 1`, iOS `MARKETING_VERSION 1.0`).

## Unreleased: ship candidate (branch `feat/scalvs-12h-claude-build`, 3 December 2026)

### Sign-in and accounts
- Sign-in is Cumulus ID only (PKCE, issuer origin with the Russia mirror setting). The former Amazon-hosted sign-in option is removed from every sign-in path, settings key, env example and dependency. A test in `tests/` proves it is not offered.
- The sign-in screen names only the providers that `GET <issuer>/api/auth/providers` returns. Direct Google and Apple buttons wait on the Cumulus ID `provider=google|apple` hint (not in this repo).
- In-app **Delete account** (Earnings, then Account) and the public page `account/delete.html` for store deletion requests.

### Mobile (Android and iOS shells)
- Google AdMob banner in the existing ad surface. Release builds use the SCALVS ad unit IDs already in `mobile/www/ads-config.js`. Debug builds use Google TEST IDs. No new production IDs were invented.
- Android banner id quote-escaping fixed in `MainActivity.java`.
- Android: targetSdk 36, `allowBackup="false"`. Debug build, unit tests and lint pass (see PROGRESS.md, Android gate). A signed release bundle (`bundleRelease`) needs William's upload key, which is not in git.
- iOS: `PrivacyInfo.xcprivacy`, `ITSAppUsesNonExemptEncryption`, `GADApplicationIdentifier`, `NSUserTrackingUsageDescription`. Development team `WBD4HHG5RP`.

### Privacy and usage collection
- HRVST usage collector (`public/hrvst-usage.js`, the official file, app id `scalvs`). It stays idle until `HRVST_USAGE_URL` is set, so no production host is set here. Store builds need William's consent-gate decision (see the ship checklist).
- Play data safety draft: `docs/play-data-safety.md`.

### Quality
- `npm test`: 345 of 345 pass.
- `npm run check`: syntax OK, 70 files.
- `npm run build`: `dist/` builds.

### Known limits in this release
- Google and Apple sign-in buttons are not direct yet (they appear inside the Cumulus ID sign-in page).
- The FIRM Wallet tile shows "Coming soon" and "Early access" by design; it does not claim a launched wallet.
- The auto-deploy workflow no longer runs on a schedule (its 30-minute cron is removed on this branch, so Actions minutes are not spent on idle checks). It runs only by hand from the Actions tab, and only deploys when `CLOUDFLARE_API_TOKEN` is set. William decides when deploys happen.

### Not in this release
- Military (MIL) products and features. AETHER, E(O)N, Infinitum Defense and any MIL edition are untouched.
