# SCALVS.ai: Google Play data safety and App Store privacy answers

Matches the code on 3 December 2026 (`app-privacy.html`, `mobile/ios/App/App/PrivacyInfo.xcprivacy`).
Change this file in the same commit as any change to what the apps collect.

## Data safety form (Android, app id `app.scalvs`)

Data is encrypted in transit (HTTPS only; `cleartext: false`). Deletion: in the app (Earnings, Account,
Delete account) and at `https://scalvs.app/account/delete`.

| Data type | Collected | Shared | Purpose | Optional | Notes |
|---|---|---|---|---|---|
| Name | Yes | No | App functionality, account management | No | From the Cumulus ID token |
| Email address | Yes | No | App functionality, account management | No | From the Cumulus ID token |
| User IDs | Yes | No | App functionality, account management | No | Cumulus ID identifier |
| Other user-generated content | Yes | Yes (AI model provider that runs the task, and a search or connected app the person asks the agent to use) | App functionality | No | Tasks, agents, memory, automations; synced copy encrypted at rest |
| App interactions | Yes | No | Analytics | No | Amplitude sessions and screen views; IP, city, DMA, location off |
| Device or other IDs (advertising ID) | Yes | Yes (Google AdMob) | Advertising or marketing | Yes (UMP consent form, EEA/UK; decline = non-personalized) | `com.google.android.gms.permission.AD_ID` comes from Google Mobile Ads |
| Advertising data (ad interactions) | Yes | Yes (Google AdMob) | Advertising or marketing | Yes | Same consent |
| Approximate/precise location, contacts, files, health, financial, SMS, calls | No | | | | |
| Photos and audio | Not collected by us | | | | Microphone, camera and photo picker are used on the device only to attach to a task the person sends |

App-level answers: no data sold; Families policy not targeted (not for children under 13); account
creation through Cumulus ID; deletion link above.

## App Privacy (iOS "Nutrition label")

Same table: Contact info (name, email), identifiers (user ID, device ID for advertising), usage data
(product interaction), user content (other user content), and advertising data. Device ID and advertising
data are **used to track you** (AdMob) and only after App Tracking Transparency permission.

## Store review gate for HRVST (decision pending from William)

`public/hrvst-usage.js` is always on and has no opt-in. It is idle in every build until `HRVST_USAGE_URL`
is set, so the builds above do not collect through it. Before App Store or Play review of a build that has
`HRVST_USAGE_URL` set, that build needs a disclosure and consent gate (Apple 5.1.1/5.1.2, Play User Data
policy, ATT if it links usage with other companies' data), and the two forms above would list "Product
interaction" as also used for analytics through HRVST.
