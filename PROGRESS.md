# SCALVS.ai build progress

Branch `feat/scalvs-8h-claude-build` (from `main` at 9041a2c). Times are Europe/Moscow.

## 13 December 2026 — SCALVS.ai MIL (`feat/mil-ship-scalvs-2026-12-13`)

Separate edition at `/mil/`. Course-of-action, logistics and intelligence agents write UNCLASSIFIED drafts for commander approval. The commercial shell is not linked to it. Duty-token gate, ODIN submit/ingest, template engine plus an optional model endpoint, exchange exclusion for `SCALVS.ai MIL`. Apache-2.0 under `mil/LICENSE`. Guide: `docs/MIL.md`.

`npm run check` OK, `npm test` 535 tests (532 pass, 3 skip on Node 22 — those need Web Locks / Node 24, which CI uses), `npm run build` copies `dist/mil/`. Worker dry-run bundles. The edition stays off until `MIL_ENABLED=1`. Durable Object class `MilGate` is exported; the commercial `wrangler.jsonc` binding is not added yet.

## 9–10 December 2026 build session (branch `qwen6h/scalvs-ai-20261209`, Claude Code)

State at start: `npm run check` and `npm run build` OK; `npm test` failed on a machine with a real
`GEMINI_API_KEY` (tests called the live API).

| Change | Where | Tests |
|---|---|---|
| `npm test` preloads `tests/_isolate-env.mjs`, which removes host AI provider keys (`SCALVS_TEST_LIVE=1` keeps them), so tests never call live models | `package.json`, `tests/_isolate-env.mjs` | 267/267 in 7 s |
| Phone shell probe was 12 KB (icon shrank in 374af38), below the ~16 KB where throttled links stall; now `public/connect-probe.png` (32 KB noise, never shown) | `mobile/www/index.html`, `public/connect-probe.png`, `mirror/README.md` | `tests/mobile-shell.test.js` |
| Android: ads config script built by a pure, unit-tested `adsConfigScript()`; banner id escaping covers CR/LF and U+2028/9 | `MainActivity.java` | `AdsConfigScriptTest` (3) |
| `/api/sync` and `/api/run`: non-object JSON and `agent: null` get 400/run instead of 500; Vault context (100) and agent tool names (30) capped | `api/sync.js`, `api/run.js` | `tests/hardening.test.js` |
| Connector URL guard rejects trailing-dot hosts (`localhost.`); MCP client follows only same-origin redirects | `api/_vault.js`, `api/_mcp.js` | `tests/hardening.test.js` |
| Cron skips an automation that Run now is still running (no double run / double spend) | `api/automations.js` | `tests/hardening.test.js` |
| Google: `timeoutMs` bounds time to first byte; a streamed answer gets 180 s (was cut at 30 s) | `api/_google-ai.js` | `tests/hardening.test.js` |
| Stop / closed tab aborts Google and open-weight calls (was Claude only); `@search` releases the model stream | `api/run.js`, `api/search.js` | `tests/hardening.test.js` |
| Sync retry test waits for the result instead of a fixed 10–20 ms sleep (flaked under load) | `tests/sync.test.js` | — |

Found, not changed here:
- **Production is behind main.** On 9 Dec 2026 (23:30 MSK) https://scalvs.app returned 404 for `/public/icons/*` and
  `/manifest.webmanifest`, and the mirror proxies it, so the phone apps stop at "Can't reach SCALVS.ai". Deploying main
  (with `public/connect-probe.png`) fixes this; this session did not deploy.
- The shared `mobile/node_modules` lacks `@capacitor-community/admob`, and the root one lacks `playwright-core`
  (`npm run smoke`); `npm ci` is needed in those checkouts.
- `MAX_BYTES` on `/api/sync` counts UTF-16 units (more lenient than the client's UTF-8 budget); Workers AI calls get
  no abort signal (no documented option; the stream relay already cancels on disconnect).

### Second part (10 Dec, 00:20–01:20 MSK): two independent reviews (server connectors/payments/mirror; client `src/`)

| Change | Where | Tests |
|---|---|---|
| Automations cron: per-owner `autoidx:<owner>` keys next to `auto:index` (two first saves at once could drop an owner for good) | `api/automations.js`, `api/_vault.js` | `automations.test.js` |
| `hasAiProviders()` answers from the loaded list once `AI_PROVIDERS_FILE` was tried (Workers has no `fs`) | `api/_ai-providers.js` | `ai-providers.test.js` |
| Mirror refuses request targets that are not plain paths (`@evil.example/x` made it an open proxy that forwarded cookies) | `mirror/cloudrun/server.mjs` | `mirror.test.js` |
| Connectors: tools named `toString`/`constructor` no longer on by default; bad %-encoding is 400; a slow refresh/call no longer undoes a disconnect made meanwhile; parallel calls share one token refresh | `api/connectors.js` | `connectors.test.js` |
| OAuth: every redirect hop checked; token/registration POSTs never follow redirects (would resend the client secret) | `api/_oauth.js` | `connectors.test.js` |
| Browser tool: address checked after every navigation and before each step; `press` refused on password/payment fields; a timed-out step closes the browser | `api/_browser.js` | `browser-tool.test.js` (new) |
| x402: one signed payment runs one call (claimed before the call, released on failure); facilitator 10 s timeout | `api/_x402.js` | `x402.test.js` |
| Worker: unexpected API errors are JSON 500 with the security headers; dev server answers them 500, not 404 | `worker.js`, `dev-server.mjs` | `x402.test.js` |
| Web reader plugin reads at most 450 KB; desktop window loads only its own offline page from `file://` | `api/plugins.js`, `desktop/` | `desktop.test.js` |
| Sync: keepalive chosen by UTF-8 bytes (a 30–60K-character Cyrillic save failed every retry) | `src/sync.js` | `sync.test.js` |
| Runs: stream reader carries the unfinished tail and flushes at the end (complete answers failed as "ended early"); non-JSON replies give the normal error | `src/runner.js`, `src/grok.js` | `runner-stream.test.js` (new) |
| Only a 503 with `mode: "demo"` switches runs/forecasts to demo (any 503 did, for the whole session) | `src/runner.js`, `src/forecaster.js` | `runner.test.js`, `forecast.test.js` |
| Forecast start: network failure no longer locks the form; credit re-checked at charge time | `src/forecaster.js`, `src/views/forecast.js` | `forecast.test.js` |
| Saved state with broken fields loads with defaults (was a blank app); billing follows only an https checkout/portal link; service worker cache writes kept alive, no-store skipped | `src/store.js`, `src/billing.js`, `sw.js` | `store.test.js`, `billing.test.js`, `sw.test.js` (new) |

Result: `npm run check` OK, `npm test` 308/308, `npm run build` OK; Android `assembleDebug testDebugUnitTest` OK,
installs and starts on the test phone.

Found, not changed: two tabs each write the whole state to `localStorage` (the later tab can overwrite the other's
runs and credit use; needs a `storage`-event merge); on reload `src/app.js` marks interrupted runs failed before
`recoverInterrupted()` sees them (changing it would change what people see).

### Third part (10 Dec, 01:30–02:00 MSK): server modules not yet reviewed

| Change | Where | Tests |
|---|---|---|
| AI budget: an inline image in a vision call is charged a fixed 2,500 tokens, not one per base64 character (one 1280 px photo reserved ~12.7k neurons, over the 9.5k daily cap, so Vision was always refused). Send this change back to conjure-llm's copy | `api/_ai-budget.js` | `ai-budget.test.js` |
| Model-server pool: Stop during the circuit breaker's half-open probe no longer locks that server out for the isolate's life; retried error responses are closed (held connections). Same change is due in Conjure's `src/resilience.js` | `api/_resilience.js` | `resilience.test.js` |
| Gmail draft: To/Subject can't carry CR/LF (a prompt-injected `to` could add a hidden Bcc); model-supplied counts clamped to 1..max | `api/_native.js` | `native-tools.test.js` (new) |

Reviewed, no change: `_vault`, `_owner`, `_internal`, `_sync-store`, `scalvs-agent` (token checks), `grok.js` share
(output escaped, images not rendered), `_ai-anthropic`, conjure local/API jobs (re-validated each step), desktop and
phone shell. `api/openclaw/` and `_conjure-client.js` are synced copies and were not edited.
Cross-tab state: a plain `storage`-event merge would be worse: a second tab's `recoverInterrupted()` marks the first
tab's live runs stopped, and the first tab would adopt that and abort them. It needs run ownership per tab (Web Locks
or BroadcastChannel).

Result (01:52): `npm run check` OK, `npm test` 316/316, `npm run build` OK. No Android changes.

### Fourth part (10 Dec, 01:53–02:20 MSK): stream readers and unbounded reads

| Change | Where | Tests |
|---|---|---|
| Share: only raster images (png/jpeg/webp/gif) are stored, at most ~4 MB per snapshot; a body over 13 MB (more than the client ever sends, chunked or not) is 413; a damaged stored snapshot reads as 404. The shared view treats a non-JSON reply as a normal error | `api/grok.js`, `src/views/shared.js` | `share.test.js` (new) |
| Stream readers: a CRLF blank line split across network chunks, or a last event without the closing blank line, was lost (MCP connector answers, Workers AI relay, search's model stream; the Anthropic relay had the split-CRLF case) | `api/_mcp.js`, `api/_workers-ai.js`, `api/search.js`, `api/run.js` | `mcp-sse.test.js`, `workers-ai-relay.test.js`, `search-events.test.js` (new) |
| Gemma streams: text the thought-stripper still held was sent after `[DONE]`, where readers have stopped; a last line without a newline was dropped | `api/_google-ai.js` | `google-ai.test.js` |
| Unbounded reads capped: Drive / OneDrive / Cumulus Drive file content (256 KB), robots.txt, OAuth discovery/registration/token answers (64 KB), MCP plain-JSON answers (4 MB). `readUpTo` helper in `_vault.js` | `api/_drive.js`, `api/_native.js`, `api/_crawl.js`, `api/_oauth.js`, `api/_mcp.js`, `api/_vault.js` | `drive.test.js`, `native-tools.test.js`, `oauth-limits.test.js` (new) |

Not changed: Conjure local jobs round-trip unsigned through the browser (replaying a step re-spends AI, bounded by the
shared daily budget and per-IP limit); sealing them needs a protocol change on both sides.

Also: the dev server (`dev-server.mjs`) served the whole checkout on every interface, including `.env`, `.dev.vars`,
`.git`, `data/` and `node_modules/`; those now answer 404 (production serves only `dist/`).

Result (02:25): `npm run check` OK, `npm test` 334/334, `npm run build` OK. No Android changes (the phone shell loads
the site remotely). An independent review of this part's diff found no bugs.

### Fifth part (10 Dec, 02:26–03:00 MSK): request bodies, client modules not yet reviewed

| Change | Where | Tests |
|---|---|---|
| A declared API body over 16 MB is refused (413) before any handler parses it; `/api/sync` reads at most 4× its limit instead of the whole body | `worker.js`, `api/sync.js` | `hardening.test.js`, `sync.test.js` |
| Weather plug-in: one geocoder request per word of the place name (up to ~50 subrequests); now at most 6. A forecast reply without data is a plain answer | `api/plugins.js` | `plugins.test.js` |
| Sync: `RegExp.test(undefined)` is true, so items with no id (or a numeric one) were synced and merged into one; ids must be strings | `src/sync-doc.js` | `sync.test.js` |
| Saved state: a forecast without `job`, a run without `steps`, or a broken `wallet.exchange` part stopped the app (or Earnings) at start; a stale `asking` flag survived reloads | `src/store.js`, `src/exchange.js` | `store.test.js`, `forecast.test.js`, `exchange.test.js` |
| Forecasts: one failed engine probe (offline, a 502 page) made every later forecast a silent demo until reload; it is asked again at start. A ReportAgent error removes only its own question | `src/forecaster.js` | `forecast.test.js` |
| A JSON `null` reply reads as `{}` in the client's error paths (schedule, billing, Imagine, runs, forecasts) | `src/*.js` | `forecast.test.js` |
| Search view: a source's number was not escaped and its link had no scheme check (`javascript:`); a `[1]` inside a link's address got a citation link put into it; saved threads of the wrong shape broke the view | `src/views/search.js` | `search-view.test.js` (new) |
| A connector tool without a description, or an automations reply without a list, broke the whole view; a generated image is shown only as `data:image`/https | `api/connectors.js`, `src/views/connect.js`, `src/views/automations.js`, `src/views/command.js` | — |
| Composer: a 0×0 image (an SVG without a size) is refused instead of attached as `data:,`; a microphone start that throws no longer leaves voice input stuck on | `src/grok.js` | — (browser APIs) |

Not changed: Studio, Automations and Connect forms lose typed but unsaved text when the view re-renders (a run
streaming or a sync pull); fixing it means writing drafts back on input.

Also: the shared-chat view ignores a slower answer for a link opened earlier; the Automations form can't create
twice on a double submit and a failed on/off switch flips back; billing catalog/entitlement fields are typed before
the Earnings page shows them (`shared-view.test.js` new, `billing.test.js`).

Result (02:52): `npm run check` OK, `npm test` 348/348, `npm run build` OK. No Android changes.

Later (03:00): ids written into `data-id` attributes and the agent picker are HTML-escaped (defence in depth; normal
ids render the same), and a JSON `null` POST body to `/api/automations/:id` (was a 500 TypeError) or
`/api/connectors` is treated as empty (`automations.test.js` +1). `npm run check` OK, `npm test` 349/349,
`npm run build` OK.

## 2 December 2026 build session (Claude Code)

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

Not yet: OpenBot's per-person browser computer with human takeover, shell workspace, CEL policy
language, Slack/Teams channels. (Audit trail: added this session, API only.)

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
