# SCALVS.ai privacy policy: DRAFT for William's review

> **Not published.** This draft is not linked from the app, not copied into `dist/`, and not on any store listing. The live page `privacy.html` is still the Chrome extension's policy. Before this replaces it, William must approve the wording, fill the `[brackets]`, and decide the open items marked **DECISION**.
>
> Facts below come from the code as of 3 December 2026: `docs/play-data-safety.md`, `public/amplitude-boot.js`, `scripts/mixpanel-boot.mjs`, `src/grok.js`, `api/sync.js`, `api/account.js`, `api/connectors.js`, `api/automations.js`.

Last updated: [date]. Operator: The Infinitum Corporation. Contact: [privacy contact address, to confirm].

## What we collect

- **Your Cumulus ID account.** You sign in with a Cumulus ID (Google and Apple sign-in are offered by Cumulus ID itself). SCALVS keeps the Cumulus ID account identifier so your data can follow you across devices. Cumulus ID is run separately and is managed at `id.cumuluscloud.app`.
- **Your synced work, when signed in.** Agents, teams, Context Vault entries, Command Center runs and forecasts, automations and their run history. This is stored on our servers, sealed (encrypted) under a server key and tied to your account.
- **Connected apps, when you connect them.** Access tokens for each app you connect are kept on our servers, sealed the same way. A connector audit trail records each tool call an agent made (time, app, tool, whether it was a write, and whether it worked). It does not record arguments or output.
- **Text you send.** Tasks, agent instructions and Command Center text are sent to our servers to run. The servers send the text to an AI model provider to produce the answer. Private chats are not saved in the app.
- **Voice input.** When you allow the microphone and use the mic button, your device's speech recognition turns your voice into text. The app reads the text only. The app does not record or upload audio itself. Whether your device's speech service handles audio is a platform setting.
- **Usage analytics.** Amplitude records page views and sessions in the web app and in the Android and iOS apps (with device IDs; the native apps turn off location, IP and advertising IDs). On the web, Mixpanel also records page views and sessions when it is enabled for the site. Neither records clicks, form entries, session replays or IP-based location.
- **Ads.** Off in every current build. [If ads are switched on, this policy must add advertising IDs and Google AdMob, and the consent flow.]

We do not collect precise or approximate location, contacts, photos or files from your device, or payment card details in the app (purchases, where offered, are handled by the payment provider). [William to confirm for each store build.]

## Why we use it

To run the service you ask for (sign-in, sync, agent runs, connected apps), to keep it working and secure, and to understand which pages and sessions are used.

## Who we share it with

- **AI model provider.** The text of your tasks is sent to the model that runs them. [Name the provider once confirmed.]
- **Hosting and infrastructure** that runs SCALVS servers.
- **Amplitude** (analytics: page views and sessions) and, on the web when enabled, **Mixpanel** (same events).
- **Apps you connect** receive the tool calls your agents make for them, using your own connection.

We do not sell your data.

## Analytics and choice

**DECISION (William):** the app does not yet offer a switch to turn Amplitude analytics off. The internal store-launch rules say no data collection may run without an off switch, so William must either add one or record a reason it is not needed. Until decided, this section describes the behaviour as it is.

## Keeping and deleting your data

- Signed-in synced data stays until you delete it. **Delete account data** (Earnings & account page, while signed in) removes your synced agents, teams, Context Vault, runs, forecasts, automations and run history, connected-app tokens and the connector audit trail.
- You can also ask for deletion on the account deletion page: [public deletion URL, host to confirm].
- Deleting SCALVS data does not delete your Cumulus ID account. Manage that at `id.cumuluscloud.app`.
- Shared chat snapshots expire on their own after 90 days.
- Signed-out data stays on your device until you clear it or uninstall the app.

## Children

SCALVS.ai is not designed for children under [age, to confirm]. [William to confirm the target audience.]

## Security

Data is sent over HTTPS. Account data is sealed on the server. Connector tokens are not returned to the browser.

## Changes

We will update the "Last updated" date when this policy changes. [Add how users are told.]
