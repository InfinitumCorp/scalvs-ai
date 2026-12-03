// Zero-dependency local dev server: serves static files and runs /api/run
// the same way the Worker does (Web-standard Request -> Response handlers).
// Usage: ANTHROPIC_API_KEY=sk-... node dev-server.mjs   (key optional)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserConfig } from './scripts/browser-config.mjs';
import { mixpanelBoot } from './scripts/mixpanel-boot.mjs';
import { hrvstBoot } from './scripts/hrvst-boot.mjs';
import * as runApi from './api/run.js';
import * as forecastApi from './api/forecast.js';
import * as connectorsApi from './api/connectors.js';
import * as automationsApi from './api/automations.js';
import { imagine, share } from './api/grok.js';
import { applyGeoArgs, GEO_HELP } from './api/geo-settings.js';
import * as scalvsAgentApi from './api/scalvs-agent.js';
import * as searchApi from './api/search.js';
import * as syncApi from './api/sync.js';
import * as accountApi from './api/account.js';
import * as telegramApi from './api/telegram.js';
import * as slackBotApi from './api/slack-bot.js';
import * as discordBotApi from './api/discord-bot.js';
import * as teamsBotApi from './api/teams-bot.js';
import * as whatsappApi from './api/whatsapp.js';

const APIS = { '/api/run': runApi, '/api/forecast': forecastApi, '/api/imagine': { POST: imagine }, '/api/share': { GET: share, POST: share }, '/api/openclaw': scalvsAgentApi, '/api/search': searchApi, '/api/sync': syncApi, '/api/account': accountApi, '/api/telegram': telegramApi, '/api/slack/events': slackBotApi, '/api/discord/interactions': discordBotApi, '/api/teams/messages': teamsBotApi, '/api/whatsapp': whatsappApi };

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 3000);

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(GEO_HELP);
  process.exit(0);
}
let geoOn = false;
try {
  geoOn = applyGeoArgs(process.argv.slice(2), process.env, ROOT);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png',
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    const isConnectors = url.pathname.startsWith('/api/connectors') || url.pathname === '/api/oauth/callback';
    const isAutomations = url.pathname.startsWith('/api/automations');
    const api = isConnectors ? { [req.method]: connectorsApi.handle } : isAutomations ? { [req.method]: automationsApi.handle } : APIS[url.pathname];
    if (api) {
      const handler = api[req.method];
      if (!handler) { res.writeHead(405).end(); return; }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const request = new Request(url, { method: req.method, headers: req.headers, signal: abort.signal, body: chunks.length ? Buffer.concat(chunks) : undefined });
      const response = await handler(request);
      const outHeaders = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie?.() || [];
      if (cookies.length) outHeaders['set-cookie'] = cookies;
      res.writeHead(response.status, outHeaders);
      if (!response.body) { res.end(); return; }
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          res.write(value);
        }
      } catch { /* client went away */ }
      res.end();
      return;
    }
    const urlPath = url.pathname.replace(/\/+$/, '/');
    let path = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
    if (path === '/' || path === '\\') path = '/index.html';
    if (url.pathname === '/public/mixpanel-boot.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(mixpanelBoot());
      return;
    }
    if (url.pathname === '/public/hrvst-boot.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(hrvstBoot());
      return;
    }
    if (url.pathname === '/src/config.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(browserConfig());
      return;
    }
    const file = join(ROOT, path);
    if (!file.startsWith(ROOT) || !(await stat(file)).isFile()) throw new Error('not found');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}).listen(PORT, () => {
  console.log(`SCALVS.ai dev server → http://localhost:${PORT}`);
  console.log(`Geo routing: ${geoOn ? 'on' : 'off'}`);
});
