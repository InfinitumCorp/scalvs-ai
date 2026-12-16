# SCALVS.ai — prototype

Infinitum's AI workforce platform: build agents that research, write, code, sell and operate for you, in any browser.

This is the first working prototype of the four-step flow from the [product page](https://infinitum-corporation.vercel.app/products/scalus):

| Step | Screen | What works |
|---|---|---|
| 01 Create | **Agent Studio** | Six templates (Researcher, Writer, Coder, Sales rep, Operator, Support); name, role, instructions, tools, Context Vault, approval and schedule per agent (hourly, daily and weekly agents run on the server's automations cron and show up under Automations); plan-based agent limits; multi-agent **teams** run in sequence (/CNDCTR/-style), each agent building on the previous output. |
| 02 Connect | **Connectors** | Real connectors over the open Model Context Protocol, like Claude's: Gmail, Google Calendar, Google Drive, Slack, GitHub, Microsoft 365 and a directory of remote MCP servers (Notion, Linear, Atlassian, Asana, monday.com, Intercom, Stripe, PayPal, Figma, Canva, Wix, Sentry, PostHog, Cloudflare, Vercel, Supabase, Neon, Hugging Face, DeepWiki, Context7, Cloudflare Docs), plus **custom connectors** by URL. Per-tool agent permissions, a tool tester, Infinitum products, and the **Nexus Context Vault**. |
| 03 Run | **Command Center** | Chat-style composer to give an agent or team a task; agent output **streams in live**; **Stop** a running task; **human approval** gates; copy any agent's output; AI-credit meter per plan; schedules list. |
| Predict | **Forecasts** | Swarm forecasts from **CONJURE™**, the Infinitum prediction model: paste seed material, ask a question, and persona agents simulate reactions on Twitter- and Reddit-style platforms before a ReportAgent writes the forecast. A starter question for every Infinitum product (pick it from the Product menu); **Forecast this** on any agent result; live stage progress; Stop; resumes after reload; chat with the ReportAgent. |
| 04 Earn | **Earnings & Data Wallet** | Activity credits and capped **$SCLV** rewards on verified runs, **Data exchange** (sell usage data to ad platforms, data brokers and researchers with per-category, per-buyer consent; 85% paid back in $SCLV), ad revenue share in $SCLV (Free plan), data licensing with an 85% share, ledger, plan switcher. |

> **Simulated economy.** $SCLV, balances, sales and the ledger are mock values stored in the browser. No tokens, wallets, blockchain transactions or payments are involved. Completing a demo or live AI draft does not verify a contribution and does not award activity credits or tokens. Contribution verification and settlement remain unimplemented.

## Live vs demo mode

Agent steps run through `api/run.js`, served by the Cloudflare Worker (`worker.js`), which calls the Claude Messages API.

- **Live on OpenClaw (open source):** set `OPENCLAW_URL` (and the `OPENCLAW_TOKEN` secret) and agents run on an [OpenClaw](https://github.com/openclaw/openclaw) gateway (MIT), ahead of every other engine. Pair it with free local models for a fully open-source stack. Setup: [docs/openclaw.md](docs/openclaw.md).
- **Live on Workers AI (default on scalvs.app):** with no key set, agents run on the Worker's Workers AI binding (`WORKERS_AI_MODEL`, default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`), billed to the Cloudflare account. No provider key is needed.
- **Live on Claude:** set `ANTHROPIC_API_KEY` as a Worker secret (optionally `SCALVS_MODEL`, default `claude-sonnet-5-5`, and `ANTHROPIC_BASE_URL` for a gateway). Agents then produce real work, streamed token by token. Claude stays ahead of Workers AI and Gemini.
- **Live on Gemini (optional fallback):** set `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey). This is the free-tier API key, not Vertex AI and not a billed Google Cloud project. Gemini runs only when Claude and Workers AI are not configured, or when an earlier provider returns HTTP 429. `GEMINI_MODEL` defaults to `gemini-2.5-flash`. `GEMINI_BASE_URL` may point at another HTTPS gateway; hosts under `aiplatform.googleapis.com` are refused.
- **Demo:** with no Claude key, no Gemini key and no Workers AI binding, the function answers `503` and the app falls back to simulated agent output, so everything still works end to end.

The composer shows which mode is active.

For a self-hosted OpenAI-compatible model server, set `OPEN_WEIGHTS_URL` to its
`/v1` endpoint and `OPEN_WEIGHTS_MODEL` to an installed model. This backend is
used when Claude and Workers AI are unavailable. It supports streaming answers
from servers such as Ollama and vLLM without requiring a provider key. Streaming
preserves answer whitespace and UTF-8, hides inline `<think>` blocks even when
their delimiters cross chunks, and forwards usage accounting. Empty answers,
malformed events, provider errors and streams missing their terminal `[DONE]`
event fail the run. Stopping the client cancels the upstream response reader.
Model installation, hardware capacity and model-weight licensing remain the
operator's responsibility; configuring an endpoint does not download weights.

Provider failures and empty model responses fail the run with a retryable error; they are not replaced with a simulated successful result. A streamed answer counts only when the stream ends with an explicit completion event; provider stream errors, early disconnects and text-less streams fail the step. Approval applies only to the currently pending draft and cannot advance a team twice. **Stop** aborts the in-flight request, marks the run stopped and releases queued steps' credit reservations (the started step keeps its charge); a stopped run cannot be approved or completed afterwards. Runs left `running` by a page reload are stopped on the next load. The browser UI and its approvals are prototype controls, not a server-enforced authorization boundary for external tools.

## Google free AI models (Gemini API free tier)

Set `GEMINI_API_KEY` (a Google AI Studio key from the theinfinitumcorp@gmail.com project; `GOOGLE_API_KEY` also works) as a Worker secret and Google becomes the **first** provider for every SCALVS and METATRON mode: chat, agents, tool calls, search answers and forecasts. OmniRoute/OpenClaw, Claude, Workers AI and open weights stay as the fallback chain.

- Model choice is auto/best, never hard-coded: the model list is fetched and cached about 6 hours, then ranked (best: Gemini 4, newest Flash, Pro, Gemma 4 31B, Flash-Lite; fast: newest Flash-Lite, Gemma 4, Flash; stable before preview; non-chat models such as TTS, image, embedding and live are never chosen; Pro has no free quota, so a zero-quota 429 cools it for 24 h). Pin with `GEMINI_SMART_MODEL` / `GEMINI_FAST_MODEL`.
- 429, 403, 404, 5xx and timeouts cool that model down (Retry-After honoured) and try the next one, then fall through to the other providers. Free-tier quota is per Google project and shared by every product.
- The Gemini API does not serve Russia. We do not proxy or route around that: a "User location is not supported" error cools Google for 1 hour and requests fail over to the other providers.
- Clients never hold the key; they call this server.
- Privacy: on the free tier Google may use prompts to improve its products. Never send end-to-end-encrypted content or keys to any model.

## Add any LLM (by configuration)

Set `AI_PROVIDERS_JSON` (or `AI_PROVIDERS_FILE`, Node only) to a JSON array and each entry becomes a provider, with no code change. Google stays first (priority 10); custom entries default to priority 20 and run in priority order, then the legacy chain (OpenClaw, Claude, Workers AI, open weights). Failover and cool-downs work as for Google: 429 (24 h when the quota is zero), 5xx and timeouts cool a model, a 401 cools the provider.

| Field | Meaning |
|---|---|
| `name` | Unique id. |
| `kind` | `openai` (any OpenAI-compatible server: OpenRouter, Groq, Together, DeepSeek, Mistral, xAI, vLLM, Ollama, LM Studio, OmniRoute), `anthropic` (Messages API) or `gemini` (the Google provider: tune its priority or model lists). |
| `baseUrl` | https URL (http only for localhost), no credentials. Not used by `gemini`. |
| `apiKeyEnv` | The NAME of the env var that holds the key (upper case). Omit for keyless local servers. A literal key anywhere in the JSON rejects the entry. |
| `smart` / `fast` | A list tried in order, or `"auto"` to discover models from `GET /models`. |
| `priority`, `headers`, `enabled` | Optional. `headers` cannot carry auth. |

A bad entry is skipped with one warning; the app keeps running.

```bash
# 1. OpenAI-compatible host (Mistral)
AI_PROVIDERS_JSON='[{"name":"mistral","kind":"openai","baseUrl":"https://api.mistral.ai/v1","apiKeyEnv":"MISTRAL_API_KEY","smart":["mistral-large-latest"],"fast":["mistral-small-latest"],"priority":20}]'
# 2. Anthropic
AI_PROVIDERS_JSON='[{"name":"claude","kind":"anthropic","baseUrl":"https://api.anthropic.com/v1","apiKeyEnv":"ANTHROPIC_API_KEY","smart":["claude-sonnet-5-5"],"fast":["claude-haiku-5-5"]}]'
# 3. Local Ollama (no key)
AI_PROVIDERS_JSON='[{"name":"ollama","kind":"openai","baseUrl":"http://localhost:11434/v1","smart":"auto","fast":"auto","priority":5}]'
```

## Skills (`/` in the composer)

Start a Command Center task with `/<skill>` to run the chosen agent or team with that skill's instructions, as OpenBot bots take `/skills`: `/summarize`, `/brief`, `/email`, `/reply`, `/plan`, `/research`, `/swot`, `/review`, `/translate`, `/post`. `/skills` (or `/help`) lists them. The browser sends only the skill id; `api/run.js` looks the instructions up in `src/skills.js`, so a request cannot pass arbitrary text off as a skill. Regenerate keeps the skill.

## Search (`#/search`)

Perplexity-style answers from the live web. Ask a question, SCALVS searches, reads the top pages, and streams an answer that cites them as `[1]`, `[2]`, with source cards and follow-up questions. Threads are kept in the browser.

- **Quick** searches once and reads 6 pages. **Pro** has the model plan up to 3 more searches, reads 9 pages and follows the 3 most relevant links on them.
- The crawler (`api/_crawl.js`) identifies itself as `SCALVS-Search`, obeys `robots.txt` (user agent `scalvs-search`; a site whose `robots.txt` cannot be reached, times out, or answers 429 or 5xx is not read, and is asked again after 5 minutes), fetches public `https://` pages only, caps each page at 450 KB, and caches extracted pages for 6 hours. It picks the passages that best match the question (BM25) and drops pages that don't cover it.
- Search provider, first one configured wins: Brave Search API, Google Programmable Search, or your own SearXNG. With none, it uses the keyless Wikipedia and Hacker News APIs.
- In the Command Center composer, `@search <question>` runs the same search as a one-step run in the chat thread: the cited answer streams in, followed by its numbered sources. Stop works; it charges no AI credits and is never marked verified.
- Agents given the **Web search** tool in Agent Studio (Researcher and Sales rep templates) call the same search as a real `web_search` tool during their runs, on Claude, Workers AI or OpenClaw; other Studio tools stay simulated.
- `POST /api/search {q, depth, history}` streams `status`, `queries`, `sources`, `text`, `related`, `done` events. It needs a model (any engine above).

## Connectors

`api/connectors.js` (Worker routes `/api/connectors/*` and `/api/oauth/callback`) connects real accounts; agents then call the tools during runs (`api/run.js` tool loop, on Claude or Workers AI).

- **Remote MCP servers** (`api/_mcp.js`, Streamable HTTP): sign-in follows the MCP authorization spec (`api/_oauth.js`): protected-resource metadata, authorization-server metadata, dynamic client registration, PKCE (S256) and the `resource` indicator, with refresh. Servers without registration fall back to a pasted token (GitHub, any custom server) or a pre-registered app (Asana).
- **Built-in adapters** (`api/_native.js`): Gmail, Google Calendar, Google Drive, Microsoft 365 (Outlook, calendar, OneDrive) and Slack, which have no open MCP sign-in. They need the operator's OAuth app.
- **Custom connectors:** anyone can add a remote MCP server by URL. Only public `https://` URLs are accepted (no private addresses or intranet names such as single-label hosts, `.local`, `.internal`, `.lan` or `.home.arpa`).
- **Permissions:** read-only tools are on for agents by default; tools that write (send, post, create) start off and are switched per tool on the Connect page. Agents are told tool output is data, not instructions.
- **Audit trail:** every connector tool call an agent makes is recorded with the visitor's sealed record (time, connector, tool, whether it can write, whether it worked, normal run or browse mode; never the arguments or output), newest 200 kept. `GET /api/connectors/audit` reads it, `DELETE` clears it.
- **Storage:** tokens are sealed with AES-GCM (`CONNECT_SECRET`) in Workers KV (`CONNECT` binding), keyed by a hash of an HttpOnly session cookie. Tokens never reach the browser. Signed in with Cumulus ID, the record belongs to the account (requests carry its access token), so apps connected while signed in work on every device and in runs there. Signed out, the browser that holds the cookie owns its connections; they are never moved into an account automatically, because on a shared computer they may be someone else's tokens.

Sign-in is Cumulus://ID only. `public/cumulus-bar.js` is a copy of the Cumulus://ID account bar (`https://id.cumuluscloud.app/id/bar.js`, client `scalvs`; it sits at the right of the top bar on every page and provides `window.CumulusID`, PKCE S256, "Create a Cumulus://ID" sends `prompt=create`); there is no local password, passcode or PIN. `/api/openclaw` verifies the button's access token against the issuer's JWKS (`https://id.cumuluscloud.app/realms/cumulus`, ES256, `typ: at+jwt`, `aud: scalvs`, `exp`), confirms the session at the issuer's `userinfo`, and keys the person by the token's `sub`. `CID_ISSUER` names the issuer, or several separated by commas (for example the main realm and the separate Russian realm `https://ru-id.cumuluscloud.app/realms/cumulus`): each token is checked against the keys and `userinfo` of the issuer it names, and ids from every issuer after the first are prefixed with its host, because each realm has its own accounts. The `ru.id.cumuluscloud.app` mirror issues main-realm tokens, so it needs no entry.

Agents given **Cumulus://Cloud files** in the Studio can list the signed-in person's Drive and read its text files (Markdown, CSV, JSON, plain text; up to 256 KB, end-to-end encrypted files excluded) through the Drive API with the person's own access token (`api/_drive.js`; read-only). It is off until `CUMULUS_DRIVE_URL` names the Drive API origin, and Drive only accepts tokens issued to the `cumulus-cloud` audience, so the `scalvs` client's tokens need that audience added in Cumulus ID; until then the agent is told files aren't reachable.

Setup before deploying:

| Secret | For |
|---|---|
| `CONNECT_SECRET` | required: any long random string |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Gmail, Calendar, Drive (enable those APIs) |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | Microsoft 365 |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Slack (user token scopes) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub sign-in (optional; a personal access token works without it) |
| `ASANA_CLIENT_ID` / `ASANA_CLIENT_SECRET` | Asana |

Each OAuth app's redirect URI is `https://scalvs.app/api/oauth/callback`. Apps without their secrets show "needs setup". All other directory connectors work with no setup.

## Sync across devices (`/api/sync`)

Signed in with Cumulus ID, a person's agents, teams, Context Vault, recent run history and finished forecasts follow them to every browser, desktop and phone app where they sign in. Run history is the newest finished runs (up to 25, within 96 KB, text only, about 24 KB per run at most; history only takes the room agents, teams and the vault leave under the 256 KB cap); finished forecasts sync with their ReportAgent chat (up to 10, within 80 KB). Running and private runs, running forecasts, images, attachments and screenshots stay on the device, as do the simulated wallet, plan and billing (the plan comes from the entitlement). It runs in the background; nothing on screen changes.

- `GET /api/sync` and `POST /api/sync {doc, base}` need the Cumulus ID access token (verified like `/api/openclaw`). Records are keyed by a hash of the cid and sealed with AES-GCM (`CONNECT_SECRET`); a copy that can't be opened after a secret change counts as none and is uploaded again; 256 KB cap (counted in characters, so non-Latin text gets the same room); a save without a `doc` object is refused with 400, so a broken request can't empty the saved copy; only known fields are kept (`src/sync-doc.js`).
- Each save names the version it built on (a random id per save; the record also carries an epoch that survives saves). If another device saved first the server answers 409 with its copy, and the device merges by item id against the copy both last agreed on, if it is from the same epoch: one-sided edits, adds and deletes all survive; an item edited on both sides takes the server's version. A lost server copy is uploaded again from the device, never treated as "everything deleted".
- On a device's first sign-in, untouched starter agents and memories are not added a second time. When a different account signs in on a browser another account used, it gets its own copy (or the starter items), never a merge with what the previous person left on screen.
- Storage: one `SYNC_RECORD` Durable Object per account (SQLite-backed, Workers Free plan) checks the version and writes in one step, so two devices saving at once can't both win. Without the binding (local dev) it falls back to KV, whose read-then-write isn't atomic across regions.
- Automations follow the account too: signed in, `/api/automations` keys them to the Cumulus ID instead of the browser cookie. A browser's signed-out automations move into the first account that signs in there, once. An account's automations run on the cron with that account's connected apps and the permissions set for them (the run is marked in the Worker's memory, never by a header); signed-out ones run without connected apps, and so do ones moved in from a signed-out browser until the signed-in person switches them on again.
- Devices save 1.5 s after a change, when the tab is hidden or closed, and pull on sign-in and when the tab comes back (at most every 30 s).

## Validation

Prototype credits reset by UTC calendar month. Queued steps in active teams reserve credits; rejecting or failing a run releases its unused reservation. Plan changes are rechecked before each step. Started steps consume prototype credits even if the provider fails; these credits are not provider-token billing. Limits are browser-local and are not a production billing or authorization boundary. Active and approval-pending runs are retained independently of the 40-item finished-history limit.

Run `npm test` for agent lifecycle, streaming relay, Stop and API regression tests, and `npm run check` for a syntax check. Provider responses are fixtures; the tests do not establish live provider connectivity. Browser verification covers demo completion, visible demo labeling and unchanged reward balances. The `CI` workflow (`.github/workflows/ci.yml`) runs the check, the tests, the asset build and a Worker bundle dry run on every pull request and on `main`; auto deploy waits for it.

## Predictive forecasts (CONJURE™)

`api/forecast.js` drives CONJURE™, the Infinitum prediction model, through its HTTP API. The CONJURE engine is a self-hosted, unmodified [MiroFish](https://github.com/666ghj/MiroFish) backend. Pipeline: read seed material → build knowledge graph → generate persona agents → simulate → ReportAgent report. The job object lives in the browser; each `POST /api/forecast {action:"advance"}` performs exactly one upstream step, so every serverless call is short and live forecasts resume after a reload. The server re-validates every job it receives (step names, id format, size and round limits). Forecasts cost 60 prototype credits.

- **Live on Conjure (preferred):** set `CONJURE_URL` (e.g. `https://conjure.infinitumcorporation.ai`) and the secret `CONJURE_PRODUCT_KEY` (`cjp_scalvs_…`, issued on the Conjure Russia server). Forecasts then run on Conjure's product API (`api/_conjure-api.js`, client vendored from InfinitumCorp/Conjure `client/conjure.mjs`): `POST /v1/predictions` starts one, each advance polls `GET /v1/predictions/:id`, the structured report (outcome, probability, drivers, signals) is rendered as the markdown report, and “Ask the ReportAgent” interviews the most influential simulated persona via `/interview`. SCALVS rounds 10/20/40 map to Conjure rounds 2/4/8. The key stays server-side.
- **Live on MiroFish:** set `CONJURE_URL` without `CONJURE_PRODUCT_KEY` (and `CONJURE_TOKEN` if the engine sits behind an auth gateway; the old `MIROFISH_*` names still work). The engine itself needs its own `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL_NAME` and `ZEP_API_KEY`; run it with its Docker image or `npm run dev` from its repo.
- **Live on Workers AI (default on scalvs.app):** without `CONJURE_URL`, CONJURE™ runs inside the Worker: the nexus engine (`api/_conjure-engine.ts`, vendored from infinitum-nexus `packages/conjure`) builds a world of 12 persona agents, plays up to 6 rounds (one per request) and writes the report. Caps are enforced server-side; API POSTs are rate-limited to 60 per minute per IP (IPv6: per /64 network).
- **Demo:** with no engine URL and no AI binding (for example `npm run dev`), the app runs a labeled placeholder. No agents are simulated and the report says it is not a prediction.
- **Licensing:** CONJURE™ is the Infinitum product name; its engine, MiroFish, is open source under AGPL-3.0 and keeps its own copyright. It runs unmodified as a separate service and is called only over HTTP; none of its code is copied here. If you modify MiroFish and offer it to users over a network, the AGPL requires publishing those modifications.
- **Security:** the engine ships with no authentication and open CORS. Never expose it publicly; keep it on a private network or behind a gateway that checks `CONJURE_TOKEN`. `/api/forecast` is a prototype endpoint without user auth, so put the deployment behind access control before connecting a paid LLM key.
- **Cost:** a run makes many LLM calls. Rounds are capped at 40, following the MiroFish project's own advice to start below 40.

Other Infinitum products reuse `api/_conjure.js` unchanged: `createJob()` + `advanceJob()` + `conjureClient()`, passing their product name in `product`.

## Data exchange

People create data by using Infinitum products. `src/exchange.js` (product-agnostic, no DOM) lets them sell it and get paid in tokens:

- **Consent first.** Every category × buyer-type pair (ad platforms, data brokers, research) starts off. Nothing is sold without consent for that exact pair, and "Withdraw all consent" stops future sales.
- **What can be sold:** product usage counts, broad interest labels, purchase intent and coarse region (country/state). Never sold: message, document and prompt content, precise location, biometrics, health/financial/ID data, anything from ODIN° or a military edition, and data from minors.
- **Which products contribute:** consumer products only (`EXCHANGE_PRODUCTS`). Defense, identity and network products are excluded. Only SCALVS.ai is connected in this prototype.
- **Payout:** the person keeps 85% of each sale, paid in $SCLV. Ad revenue share is also paid in $SCLV. Points are credited once and never sold twice.
- **Global Privacy Control** is treated as an opt-out of all sales.
- **Simulated:** no data leaves the browser and no tokens or money move.

Before this goes live, it needs:

- privacy counsel to sign off;
- registration as a data broker where the law requires it (California, Vermont, Texas, Oregon);
- a "Do Not Sell or Share" link and notice at collection (CCPA/CPRA), and GDPR-grade consent records;
- signed agreements with each buyer.

Google and Meta generally do not buy broker data outright. Their routes are their own partner programs (for example Customer Match and the Conversions API), each with its own consent rules.

## Run locally

No install is required for demo mode. Node 20+. `npm install` is needed for Wrangler and, only if you turn AWS on, for `aws4fetch` (the signer). The dev server does not load it unless an AWS call is actually made.

```bash
cd scalvs
npm run dev                                  # demo mode, http://localhost:3000
# The dev server binds 127.0.0.1; set HOST=0.0.0.0 to reach it from another device on the LAN.
ANTHROPIC_API_KEY=sk-ant-... npm run dev     # live mode
CONJURE_URL=http://localhost:5001 npm run dev  # live forecasts (CONJURE engine)
```

## Deploy (Cloudflare Workers)

`wrangler.jsonc` deploys a Worker named `scalvs-ai`. `npm run build` copies only the browser files (`index.html`, `src/`, `public/`) into `dist/`, which Workers Static Assets serves. `/api/run` and `/api/forecast` go to `worker.js`, which calls the same Web-standard handlers in `api/`. The API source, tests and config never become public URLs.

```bash
npm install
npm run dev:worker       # build + wrangler dev
npm run deploy:preview   # build + upload a preview version (does not go live)
npm run deploy           # production deploy, which needs sign-off first
```

`npm run dev` (zero-dependency Node server) still works for local hacking.

### Environment variables

Set secrets with `npx wrangler secret put <NAME>`, or put them in a git-ignored `.dev.vars` for `wrangler dev`. Never commit them. With none set, the app runs in demo mode.

| Name | Kind | What it is |
|---|---|---|
| `ANTHROPIC_API_KEY` | secret | Turns on live agents. |
| `SCALVS_MODEL` | var | Optional model override (default `claude-sonnet-5-5`). |
| `ANTHROPIC_BASE_URL` | var | Optional gateway URL. |
| `OPENCLAW_URL` | var | OpenClaw gateway URL (`…/v1`). When set, agents run on OpenClaw. See [docs/openclaw.md](docs/openclaw.md). |
| `OPENCLAW_TOKEN` | secret | OpenClaw gateway token (full operator access to that gateway). |
| `OPENCLAW_AGENT` / `OPENCLAW_MODEL` | var | Optional agent target (default `openclaw/default`) and provider model override. |
| `BRAVE_SEARCH_API_KEY` | secret | Optional. Brave Search API key for Search and DeepSearch (free tier). |
| `GOOGLE_CSE_KEY` / `GOOGLE_CSE_CX` | secret / var | Optional. Google Programmable Search key and engine id (100 free queries a day). |
| `VEIL_SEARCH_URL` | var | Optional. `https://infinitumveil.app/api/search`: VEIL Search, Infinitum's own engine (no key). Used first when set. |
| `SEARXNG_URL` | var | Optional. Your own SearXNG with `format=json` enabled. With none of these, Search uses Wikipedia + Hacker News. |
| `GEMINI_MODEL` | var | Optional Gemini model (default `gemini-2.5-flash`). |
| `GEMINI_BASE_URL` | var | Optional HTTPS base. Vertex hosts are refused. |
| `GOOGLE_CLIENT_ID` | var | OAuth client id for Gmail, Drive and Calendar. Off unless this and the secret are set. |
| `GOOGLE_CLIENT_SECRET` | secret | OAuth client secret. |
| `GOOGLE_TOKEN_KEY` | secret | Optional 32-byte AES-GCM key (base64 or 64 hex chars). Otherwise derived from the client secret. |
| `GOOGLE_REDIRECT_URI` | var | Optional. Defaults to this host's `/api/google/callback`. |
| `CONJURE_URL` | var | CONJURE™ engine base URL. Must be private or behind a token-checking proxy. |
| `CONJURE_TOKEN` | secret | Token for that proxy. |
| `AWS_REGION` | var | Required before any AWS adapter turns on, together with the two keys below. |
| `AWS_ACCESS_KEY_ID` | secret | IAM access key. Least privilege for the adapters you enable. |
| `AWS_SECRET_ACCESS_KEY` | secret | IAM secret key. |
| `AWS_SESSION_TOKEN` | secret | Optional temporary credential. |
| `AWS_SQS_QUEUE_URL` | var | Standard queue URL. Off when unset, and the synchronous run/forecast path is used. |
| `AWS_DYNAMODB_TABLE` | var | Provisioned Standard table name. Off when unset; the browser keeps localStorage. |
| `AWS_CLOUDWATCH_NAMESPACE` | var | Custom-metric namespace. Off when unset. Do not use an `AWS/` prefix. |

There's no database: agent state stays in the browser (`localStorage`). Google OAuth tokens, when connectors are enabled, are encrypted with AES-GCM and kept in an HttpOnly cookie instead. This app has no Supabase schema.

## Google Workspace

Optional. Nothing calls Google unless both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. The Connect screen then sends Email, Docs & files, and Calendar through OAuth 2.0 with PKCE and a `state` check. The person consents on Google's own screen. Other connectors stay simulated.

| Connector | Actions | Scopes |
|---|---|---|
| Email | List and read threads. Save a draft. Mail is never sent. | `gmail.readonly`, `gmail.compose` |
| Docs & files | List files. Read text, or export a Doc, Sheet or Slides file as text. | `drive.readonly` |
| Calendar | List upcoming events. Create an event on the primary calendar, without guests. | `calendar.events` |

`gmail.compose` is the narrowest scope Google offers that can create a draft. This app never calls Gmail's send methods. Calendar events are created without attendees, so Google is not asked to mail invitations.

Create a Web application OAuth client in a Google Cloud project and leave billing off. Enable the Gmail, Google Drive and Google Calendar APIs. Register the redirect URI `https://<host>/api/google/callback` (locally, `http://localhost:3000/api/google/callback`). The refresh token and access token are sealed with AES-GCM before they are stored. Set `GOOGLE_TOKEN_KEY` to a 32-byte key, or leave it unset to derive one from `GOOGLE_CLIENT_SECRET`. Disconnecting the last Google connector revokes the token.

## AWS Always Free

Optional, and off with no change to demo or live behavior unless `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and that service's own variable are set. These adapters do not call Bedrock or any other paid AWS API. Confirm the current Always Free numbers on the AWS Free Tier page before enabling them; the code is shaped for the limits below.

| Service | Turns on with | Always Free shape used here |
|---|---|---|
| SQS | `AWS_SQS_QUEUE_URL` | Standard queue. 1 million requests per month. A step is one send, one short receive (`WaitTimeSeconds` 0), and one delete. |
| DynamoDB | `AWS_DYNAMODB_TABLE` | One provisioned Standard table at 25 RCU and 25 WCU, 25 GB. On-demand (`PAY_PER_REQUEST`) is not used and bills. |
| CloudWatch | `AWS_CLOUDWATCH_NAMESPACE` | Two custom metrics and no dimensions: `AgentRunErrors` and `QueueFailures`. The first 10 custom metrics are free. Dimensions would each count as another metric. Puts are best-effort and do not delay or fail the request. |

Create the queue and the table yourself. Do not switch the table to on-demand.

```bash
aws sqs create-queue --queue-name scalvs-jobs \
  --attributes VisibilityTimeout=90,ReceiveMessageWaitTimeSeconds=0
aws dynamodb create-table --table-name scalvs-state \
  --attribute-definitions AttributeName=pk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH \
  --billing-mode PROVISIONED \
  --provisioned-throughput ReadCapacityUnits=25,WriteCapacityUnits=25 \
  --table-class STANDARD
```

SQS holds one agent step or one forecast step so a Worker timeout can be retried from the message. `POST /api/run` and `POST /api/forecast` stay synchronous when the queue URL is unset. A step larger than 200 KB is refused by the queue and the client uses the synchronous path. A queued step runs with the sign-in (session cookie or Cumulus ID token) of the request that ticks it, so connected apps work as on the synchronous path and no credential is stored in the queue. Visibility is 90 seconds. If five ticks do not receive a step (a busy queue hands out other callers' messages), the client runs it on the synchronous path; the queued copy is never run and expires. A step still queued 15 minutes after it was sent is deleted without running, by whichever tick receives it.

DynamoDB stores one item per profile code (`pk`) so a second browser can load the same agents, runs, and vault. localStorage remains the default and the on-device copy. The item is capped at 20 KB: one write is then 20 WCU, under the 25 WCU ceiling, and an eventually consistent read of that item is a few RCU, under the 25 RCU ceiling. Larger state is kept only in the browser. Private chats are never uploaded (they also cannot be shared, saved to memory, forecast or turned into an automation), and the item is written only when something besides its timestamp changes. A stored item that still holds private chats from an older build is rewritten without them the next time a browser loads it. The profile code is the access key for that item. The Connect screen shows it only when this adapter is on.

Give the IAM user only `sqs:SendMessage`, `sqs:ReceiveMessage`, `sqs:DeleteMessage`, and `sqs:ChangeMessageVisibility` on that queue, `dynamodb:GetItem` and `dynamodb:PutItem` on that table, and `cloudwatch:PutMetricData` for the namespace. Do not grant Bedrock.

## Structure

```
index.html            app shell + sidebar
src/app.js            hash router, re-rendering
src/store.js          localStorage state (agents, teams, runs, vault, wallet)
src/runner.js         run lifecycle: sequencing, approvals, credits, rewards
src/data.js           templates, plans, connectors, reward rules
src/google.js         Connect-screen helper for optional Google OAuth
src/views/*.js        command, studio, connect, earnings
src/styles.css        clean white UI
worker.js             Cloudflare Worker: /api/* routes, assets for the rest
api/run.js            agent step (Claude, then Workers AI, then optional Gemini)
api/_gemini.js        Google AI Studio Gemini client
api/google.js         Google Workspace OAuth connectors
api/_google.js        PKCE, AES-GCM token cookie, Gmail/Drive/Calendar calls
api/_aws.js           optional SQS, DynamoDB, and CloudWatch (Always Free)
api/jobs.js           optional SQS step queue
api/state.js          optional DynamoDB profile store
src/queue.js          client: use the queue only when the server enabled it
src/remote.js         client: localStorage sync when DynamoDB is enabled
api/forecast.js       CONJURE™ forecast proxy
api/_conjure.js       CONJURE™ client + one-step-per-call job state machine
src/forecaster.js     browser forecast driver, demo mode, resume, ReportAgent chat
src/exchange.js       data exchange: consent, points, sales and $SCLV payouts
src/views/forecast.js Forecasts screen
dev-server.mjs        zero-dependency local server
```

## Next steps

- Cumulus://Cloud files for agents: set `CUMULUS_DRIVE_URL` and give the `scalvs` client's tokens the `cumulus-cloud` audience (Cumulus ID audience mapper) to turn the read-only tool on; saving files from agents is not built

© 2026 Infinitum Corporation

