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
