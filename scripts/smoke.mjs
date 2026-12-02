// Browser smoke test: serves the app with dev-server.mjs and opens every screen in headless
// Chrome. Fails on any uncaught page error, any console error from this origin, or a screen that
// doesn't render. No keys and no network beyond localhost: the app runs in demo mode.
//
//   CHROME_PATH=/path/to/chrome node scripts/smoke.mjs
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const SCREENS = ['command', 'search', 'studio', 'connect', 'forecast', 'earnings', 'automations'];
const PORT = Number(process.env.SMOKE_PORT || 3199);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const chrome = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => p && existsSync(p));
if (!chrome) { console.error('No Chrome found; set CHROME_PATH.'); process.exit(1); }

const env = { ...process.env, PORT: String(PORT) };
for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'CONJURE_URL']) delete env[k];
const server = spawn(process.execPath, ['dev-server.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
const stop = () => server.kill();
process.on('exit', stop);

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(ORIGIN)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('dev server did not start');
}

const failures = [];
try {
  await waitForServer();
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  let screen = 'load';
  page.on('pageerror', (e) => failures.push(`${screen}: page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url || '';
    // Third-party hosts are unreachable here on purpose (no network); only this origin counts.
    if (url && !url.startsWith(ORIGIN)) return;
    // A third-party API refusing localhost (CORS) is about the host, not the app.
    const blocked = m.text().match(/Access to fetch at '([^']+)'/);
    if (blocked && !blocked[1].startsWith(ORIGIN)) return;
    // The vendored Amplitude SDK logs from this origin when api2.amplitude.com can't be reached.
    if (/^Amplitude Logger \[Error\]: Failed to fetch/.test(m.text())) return;
    if (/Failed to load resource/.test(m.text()) && !url.startsWith(`${ORIGIN}/src`) && !url.startsWith(`${ORIGIN}/public`)) return;
    failures.push(`${screen}: console error: ${m.text()}`);
  });
  page.on('requestfailed', (r) => {
    if (r.url().startsWith(ORIGIN) && /\.(js|css|html)(\?|$)/.test(r.url())) failures.push(`${screen}: failed to load ${r.url()}`);
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  for (const s of SCREENS) {
    screen = s;
    await page.evaluate((h) => { location.hash = h; }, `#/${s}`);
    try {
      await page.waitForSelector(`#main .view-${s}`, { timeout: 8000 });
      const text = (await page.textContent('#main')).trim();
      if (text.length < 20) failures.push(`${s}: screen rendered almost nothing`);
      console.log(`ok  ${s}`);
    } catch {
      failures.push(`${s}: screen did not render`);
    }
  }
  // One task end to end in demo mode: it runs, streams and finishes as a completed run.
  screen = 'demo run';
  await page.evaluate(() => { location.hash = '#/command'; });
  await page.waitForSelector('#run-form textarea');
  await page.fill('#run-form textarea', 'Smoke test: list three uses for a paperclip');
  await page.evaluate(() => document.getElementById('run-form').requestSubmit());
  try {
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('scalvs.state.v1') || '{}');
      const r = (s.runs || []).find((x) => /paperclip/.test(x.task || ''));
      return r && r.status !== 'running' && r.status;
    }, null, { timeout: 30000 });
    const status = await page.evaluate(() => JSON.parse(localStorage.getItem('scalvs.state.v1')).runs.find((x) => /paperclip/.test(x.task)).status);
    if (status !== 'completed' && status !== 'awaiting_approval') failures.push(`demo run: ended as ${status}`);
    else console.log(`ok  demo run (${status})`);
  } catch {
    failures.push('demo run: did not finish in 30 s');
  }
  // Agent Studio: editing an agent saves it (the free plan's agent slots are already used by
  // the starter agents, so the edit form is the path every plan has).
  screen = 'studio edit';
  const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('scalvs.state.v1') || '{}'));
  await page.evaluate(() => { location.hash = '#/studio'; });
  await page.waitForSelector('[data-action="edit-agent"]');
  await page.click('[data-action="edit-agent"]');
  await page.waitForSelector('#agent-form input[name="name"]');
  await page.fill('#agent-form input[name="name"]', 'Smoke Agent');
  await page.evaluate(() => document.getElementById('agent-form').requestSubmit());
  await page.waitForTimeout(300);
  if (!((await state()).agents || []).some((a) => a.name === 'Smoke Agent')) failures.push('studio edit: change not saved');
  else console.log('ok  studio edit');

  // Forecasts: one demo forecast runs to a completed report.
  screen = 'demo forecast';
  await page.evaluate(() => { location.hash = '#/forecast'; });
  await page.waitForSelector('#fc-form textarea[name="question"]');
  await page.fill('#fc-form textarea[name="question"]', 'Will small agencies adopt AI agents for client reporting next year?');
  await page.fill('#fc-form textarea[name="seed"]', 'Agencies report rising client demand for weekly reporting. Several tools now automate dashboards, and pricing pressure is high across the market this year.');
  await page.evaluate(() => document.getElementById('fc-form').requestSubmit());
  try {
    await page.waitForFunction(() => {
      const f = (JSON.parse(localStorage.getItem('scalvs.state.v1') || '{}').forecasts || [])[0];
      return f && f.job.status !== 'running';
    }, null, { timeout: 60000 });
    const f = (await state()).forecasts[0];
    if (f.job.status !== 'completed' || !f.job.report) failures.push(`demo forecast: ended as ${f.job.status}`);
    else console.log('ok  demo forecast');
  } catch {
    failures.push('demo forecast: did not finish in 60 s');
  }

  // Automations: one is created on the server (cookie-owned, signed out) and listed.
  screen = 'automation create';
  await page.evaluate(() => { location.hash = '#/automations'; });
  await page.waitForSelector('#auto-form textarea[name="task"]');
  await page.fill('#auto-form textarea[name="task"]', 'Smoke automation: summarize AI news');
  await page.evaluate(() => document.getElementById('auto-form').requestSubmit());
  try {
    await page.waitForFunction(() => document.querySelector('#main')?.textContent.includes('Smoke automation'), null, { timeout: 8000 });
    const listed = await page.evaluate(async () => (await (await fetch('api/automations')).json()).automations.some((a) => a.task.startsWith('Smoke automation')));
    if (!listed) failures.push('automation create: not saved on the server');
    else console.log('ok  automation create');
  } catch {
    failures.push('automation create: not shown after saving');
  }

  await browser.close();
} catch (e) {
  failures.push(`setup: ${e.message}`);
} finally {
  stop();
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Smoke OK: ${SCREENS.length} screens`);
