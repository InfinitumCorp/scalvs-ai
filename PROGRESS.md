# SCALVS.ai build progress

Branch `feat/scalvs-8h-claude-build` (from `main` at 9041a2c). Times are Europe/Moscow.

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
| Automations: Run now cooldown (429 + Retry-After for 60 s), round-robin cron across owners, one broken owner can't stop the cron, owners with no automations leave the index | `api/automations.js` | `tests/automations.test.js` (new) |
| OpenBot-style `/skills` in the composer: `/summarize`, `/brief`, `/email`, `/reply`, `/plan`, `/research`, `/swot`, `/review`, `/translate`, `/post`; `/skills` lists them. Server looks instructions up by id | `src/skills.js`, `api/run.js`, `src/views/command.js` | `tests/skills.test.js` |
| Tool loop: colliding connector/plug-in tool names get `_2`, `_3`... so the provider accepts the request | `api/run.js` | `tests/api.test.js` |

### Branches reviewed

- Brought in: `cid-jwks-new-key` (cherry-pick), `feat/search-mention` (re-implemented on main's search).
- Already in main: `feat/web-search`, `feat/veil-search`, `feat/veil-search-on`, `feat/cumulus-id-sign-in`, `feat/i18n`, `cursor/geo-dat-datasets-d674`, `feat/admob`, `feat/x402`, `feat/langfuse`, `feat/exa-search`, `feat/amplitude`, and the 0-ahead branches.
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
language and audit trail, Slack/Teams channels.

### Checks

`npm test`, `npm run check`, `npm run build` and `wrangler deploy --dry-run` pass locally.
Android/iOS/desktop packaging runs in CI (`.github/workflows/mobile.yml`, `desktop.yml`); not run
on this PC.
