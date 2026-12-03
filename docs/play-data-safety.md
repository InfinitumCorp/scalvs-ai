# Google Play Data safety: SCALVS.ai Android app

Answers for the Play Console **Data safety** form and the **Account deletion** declaration, written from the code in this repo as of round 43 (3 December 2026). The app's package is `app.scalvs`. Check each answer in Play Console before submitting. A later build that changes any item below needs this file and the form updated together.

Sources checked: `mobile/android/app/src/main/AndroidManifest.xml`, `mobile/android/app/build.gradle`, `mobile/android/variables.gradle`, `mobile/android/app/src/main/java/app/scalvs/Analytics.java`, `mobile/android/app/src/main/java/app/scalvs/MainActivity.java`, `mobile/www/ads.js`, `mobile/www/ads-config.js`, `public/amplitude-boot.js`, `public/amplitude.vendor.js`, `src/grok.js`, `account-delete.html`.

## Summary for the form

| Question | Answer from the code |
|---|---|
| Does the app collect or share user data? | Yes (collected). Shared only where noted below. |
| Is all data encrypted in transit? | Yes, as far as the code shows: the app talks to SCALVS servers, Cumulus ID and Amplitude over HTTPS. |
| Can users request that data is deleted? | Yes, in the app and by web request (see **Account deletion** below). |
| Does the app follow the Families policy? | Not designed for children. Confirm the target audience in Play Console. |

## Data types

| Play data type | Collected | Shared | Purpose | Optional | What it is in the app |
|---|---|---|---|---|---|
| Personal info: **User IDs** | Yes | No | Account management, app functionality | No, for sign-in features | Cumulus ID account identifier, used for sign-in and cross-device sync. |
| Messages: **Other in-app messages** | Yes | See note | App functionality | Yes (signed-out or private use) | Tasks, agent instructions and Command Center text sent to the server to run. Private chats are not saved (`src/grok.js`). What the server keeps per account is listed on the deletion page. |
| App activity: **App interactions** | Yes | No (service provider only) | Analytics | No | Amplitude page views and sessions only (`public/amplitude.vendor.js`: `pageViews` and `sessions` on, element, form, network, web-vital and performance tracking off). Native builds also turn off autocapture of elements and frustration events, and remote config (`Analytics.java`). |
| Device or other IDs: **Device ID** | Yes | No | Analytics | No | Amplitude's random device ID. The Android build turns off the advertising ID and app set ID as device IDs (`Analytics.java`). |
| Audio: **Voice or sound** | Check | Check | App functionality | Yes | Voice input in the composer uses the WebView's speech recognition when the mic is allowed (`src/grok.js`). The app's own code does not record or upload audio. Whether the platform speech service sends audio off the device is a platform detail. Confirm it on a device before answering. |

**Note on messages:** SCALVS sends the text to its own server. The server then calls the AI model that runs the task. Decide whether the model provider counts as "shared" under Play's definition, and answer the form to match. Play's definition does not count a service provider that processes data only for you, but the model provider's terms should be checked.

**Not collected by the app's own code, so not declared:** precise or approximate location (`locationListening` is off, and the app does not request location permission), contacts, photos or files on device, crash logs (Amplitude diagnostics are off), financial info, health info.

## Advertising (off in every current build)

The AdMob banner is built but **off**. `ADS_ENABLED` is `false` in every build type in `mobile/android/app/build.gradle`, and `mobile/www/ads-config.js` has `enabled: false`.

When William turns ads on, this file and the form must change before that build ships:

- Declare **Advertising ID** and **Device or other IDs** as collected and shared with Google (AdMob), purpose **Advertising** or **Personalization**, as the ads setup needs.
- The AdMob SDK adds the `com.google.android.gms.permission.AD_ID` permission when the manifests are merged. It is not in this repo's manifest. Check the merged manifest in the release build and declare the permission to match.
- Use Google's User Messaging Platform consent form before ads in the EEA and UK. `mobile/www/ads.js` already calls it.
- Keep the Google test ad unit IDs until production IDs are supplied.

## Permissions in the app's manifest

Every permission declared in `AndroidManifest.xml`:

| Permission | Why | Data impact |
|---|---|---|
| `android.permission.INTERNET` | Talk to SCALVS, Cumulus ID and Amplitude | None by itself |
| `android.permission.ACCESS_NETWORK_STATE` | Check connectivity for the offline page | None by itself |
| `android.permission.RECORD_AUDIO` | Voice input in the composer | See the **Voice or sound** row |

No location, camera, contacts, storage, phone or notification permissions are declared. The audio-settings permission that was declared for voice input has been removed: no code in the repo or in the installed Capacitor plugins uses it, and voice input runs through the WebView's speech API, which does not need it.

## Account deletion (Play account-deletion policy)

- **Web deletion URL:** `https://<SCALVS.ai web host>/account/delete/`. The page is `account-delete.html`, built to `dist/account/delete/index.html`. Put the real host in the Play Console field. It is not set in this repo, so it has not been filled in here.
- **What a deletion removes:** the data listed on that page (synced agents, teams, Context Vault, Command Center runs and forecasts, automations and their run history, connected-app tokens, connector audit trail). Cumulus ID accounts are not deleted by SCALVS. They are managed at `id.cumuluscloud.app`.
- **Deletion endpoint:** built. `POST /api/account/delete` with the Cumulus ID token and body `{"confirm":"DELETE"}` removes the account's synced copy, automations and connector record (with its tokens and audit trail). Tested in `tests/account-delete.test.js`. It does not delete the Cumulus ID account. The synced copy is left as an empty tombstone, so a device that still holds it clears it on its next sync and does not upload it again (`tests/sync.test.js`).
- **In-app deletion:** built. On the Earnings & account page (`src/views/earnings.js`, section `#delete-account`, labelled "Delete account data"), shown only while a Cumulus ID is signed in. It asks first, then the person confirms with "Delete my data"; cancel sends nothing. Confirming calls `POST /api/account/delete` (the same client as `src/account-data.js`) and removes the same data as the web page. It does not delete the Cumulus ID account. Tested in `tests/account-delete-panel.test.js`.

## Security and retention

- Synced account data is sealed on the server (see `api/sync.js`) and tied to the Cumulus ID account.
- Connector access tokens are kept on the server in the connector record, which is written only through `saveRecord` (`api/_vault.js`, see `api/connectors.js`). That seals it with AES-GCM under `CONNECT_SECRET`, the same key as sync data, so the stored value holds no token and a different secret cannot open it. `tests/connector-vault-seal.test.js` checks this. During a secret rotation, `CONNECT_SECRET_PREVIOUS` lets a record sealed under the old secret open; its next save re-seals it under the new one (same test file).
- Automations (their task text and run output) are sealed the same way: each owner's list is stored under `auto:<owner>` as AES-GCM under `CONNECT_SECRET`, and an older plain-JSON list is still read and sealed on its next save. `tests/automations.test.js` checks this. A rotated `CONNECT_SECRET` makes the old list unreadable, so the automations routes answer 503 and nothing is overwritten. To rotate without losing them, set `CONNECT_SECRET_PREVIOUS` to the old secret while the new one is set: the list opens under it, and its next save re-seals it under the new secret. `tests/automations.test.js` checks this.
- Android auto-backup stays **on** (`android:allowBackup="true"`), but the WebView's folder `app_webview/` is excluded from it: the cookies (the Cumulus ID session) and localStorage (the app's saved state) are never backed up to the user's Google account or moved to a new device. The rules are in `mobile/android/app/src/main/res/xml/backup_rules.xml` (Android 11 and older) and `data_extraction_rules.xml` (Android 12 and newer). Effect on restore: a reinstalled app starts signed out, and its synced account data comes back by signing in again (sync). Signed-out, device-only data does not survive a reinstall. The Android build was not run here, so check the merged manifest on a Mac.

## Target SDK and build

- `targetSdkVersion` is **36** and `compileSdkVersion` is **36** (`mobile/android/variables.gradle`). `minSdkVersion` is 24. Play requires target API 35 or higher for new apps and updates, so this is met.
- Upload as an Android App Bundle (`bundleRelease`). The upload key is not in git.

## Before you submit

1. Confirm each row in the data-types table in Play Console, especially **Voice or sound** and the model provider under **Messages**.
2. Fill in the real web host for the deletion URL.
3. Confirm the in-app deletion control (Earnings & account page, "Delete account data") is visible in the store build, signed in. (The Android backup exclusion is in place; confirm the restore effect above is acceptable.)
4. Check the merged release manifest for `AD_ID` (only once ads are on).
5. Confirm the privacy policy link (`privacy.html`) is reachable inside the app and on the Play listing.
