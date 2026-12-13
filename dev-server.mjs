// Zero-dependency local dev server: serves static files and runs /api/run
// the same way the Worker does (Web-standard Request -> Response handlers).
// Usage: ANTHROPIC_API_KEY=sk-... node dev-server.mjs   (key optional)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserConfig } from './scripts/browser-config.mjs';
import { mixpanelBoot } from './scripts/mixpanel-boot.mjs';
import * as runApi from './api/run.js';
import * as forecastApi from './api/forecast.js';
import * as googleApi from './api/google.js';
import * as jobsApi from './api/jobs.js';
import * as stateApi from './api/state.js';
import * as connectorsApi from './api/connectors.js';
import * as automationsApi from './api/automations.js';
import { imagine, share } from './api/grok.js';
import { applyGeoArgs, GEO_HELP } from './api/geo-settings.js';
import * as scalvsAgentApi from './api/scalvs-agent.js';
import * as searchApi from './api/search.js';
import * as syncApi from './api/sync.js';
import * as milApi from './api/mil.js';
import { MAX_API_BODY } from './worker.js';

const APIS = { '/api/run': runApi, '/api/forecast': forecastApi, '/api/jobs': jobsApi, '/api/state': stateApi, '/api/imagine': { POST: imagine }, '/api/share': { GET: share, POST: share }, '/api/openclaw': scalvsAgentApi, '/api/search': searchApi, '/api/sync': syncApi };

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 3000);
// Loopback only unless HOST says otherwise (e.g. HOST=0.0.0.0 to test from a phone on the LAN):
// the dev server serves the checkout and runs the APIs with the developer's keys.
const HOST = process.env.HOST || '127.0.0.1';
const tooLarge = (res) => {
  res.writeHead(413, { 'content-type': 'application/json', connection: 'close' })
    .end(JSON.stringify({ error: 'Request too large.' }));
};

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
  let url;
  // A malformed Host header must not take the server down.
  try { url = new URL(req.url, `http://${req.headers.host}`); } catch { res.writeHead(400).end(); return; }
  try {
    const isConnectors = url.pathname.startsWith('/api/connectors') || url.pathname === '/api/oauth/callback';
    const isAutomations = url.pathname.startsWith('/api/automations');
    const isGoogle = url.pathname.startsWith('/api/google');
    const isMil = url.pathname === '/api/mil' || url.pathname.startsWith('/api/mil/');
    const api = isGoogle ? { [req.method]: googleApi.handle } : isConnectors ? { [req.method]: connectorsApi.handle } : isAutomations ? { [req.method]: automationsApi.handle } : isMil ? { [req.method]: milApi.handle } : APIS[url.pathname];
    if (api) {
      const handler = Object.hasOwn(api, req.method) && typeof api[req.method] === 'function' ? api[req.method] : null;
      if (!handler) { res.writeHead(405).end(); return; }
      // Same limit as the Worker: refuse a declared oversize body up front, and count a chunked one
      // as it arrives so it is never buffered past the limit.
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_API_BODY) { tooLarge(res); req.resume(); return; }
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_API_BODY) { tooLarge(res); req.destroy(); return; }
        chunks.push(c);
      }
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
    if (path === '/mil' || path === '/mil/' || path === '\\mil' || path === '\\mil\\') path = '/mil/index.html';
    if (url.pathname === '/public/mixpanel-boot.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(mixpanelBoot());
      return;
    }
    if (url.pathname === '/src/config.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'] }).end(browserConfig());
      return;
    }
    // The dev server serves the checkout itself (on any interface HOST opens): never its dotfiles (.env,
    // .dev.vars, .git, .wrangler state), local data or dependencies.
    const parts = path.split(/[/\\]+/).filter(Boolean);
    if (parts.some((p) => p.startsWith('.')) || ['data', 'node_modules'].includes(parts[0])) throw new Error('not found');
    const file = join(ROOT, path);
    if (!file.startsWith(ROOT) || !(await stat(file)).isFile()) throw new Error('not found');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (err) {
    if (res.headersSent) { res.end(); return; }
    // An API that throws is a server error (as on the Worker), not a missing file.
    if (url.pathname.startsWith('/api/')) {
      console.error('api error', url.pathname, String(err?.message || err).slice(0, 300));
      res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Something went wrong. Please try again.' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}).listen(PORT, HOST, () => {
  console.log(`SCALVS.ai dev server → http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Geo routing: ${geoOn ? 'on' : 'off'}`);
});
