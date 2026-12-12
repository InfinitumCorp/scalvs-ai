import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { MAX_API_BODY } from '../worker.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

const port = await freePort();
const env = { ...process.env, PORT: String(port) };
delete env.HOST;
const child = spawn(process.execPath, ['dev-server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
after(() => child.kill());

const banner = await new Promise((resolve, reject) => {
  let out = '';
  const timer = setTimeout(() => reject(new Error(`dev server did not start: ${out}`)), 15000);
  child.stdout.on('data', (d) => {
    out += d;
    if (out.includes('Geo routing')) { clearTimeout(timer); resolve(out); }
  });
  child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`dev server exited ${code}`)); });
});

function send({ path = '/api/run', method = 'POST', headers = {}, write }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    write(req);
  });
}

test('the dev server listens on loopback by default', () => {
  assert.match(banner, new RegExp(`http://localhost:${port}`));
});

test('a declared oversize body is refused with 413 before it is read', async () => {
  const res = await send({
    headers: { 'content-type': 'application/json', 'content-length': String(MAX_API_BODY + 1) },
    write: (req) => { req.on('error', () => {}); req.end(); },
  });
  assert.equal(res.status, 413);
  assert.match(res.body, /too large/i);
});

test('a chunked body is cut off at the Worker limit', async () => {
  const chunk = Buffer.alloc(1024 * 1024, 0x61);
  const res = await send({
    headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
    write: (req) => {
      req.on('error', () => {});
      let sent = 0;
      const pump = () => {
        while (sent <= MAX_API_BODY) {
          sent += chunk.length;
          if (!req.write(chunk)) { req.once('drain', pump); return; }
        }
        req.end();
      };
      pump();
    },
  }).catch((err) => ({ status: 'reset', body: String(err) }));
  // The server answers 413 and closes; depending on timing the client may see the reset first.
  assert.ok(res.status === 413 || res.status === 'reset', `got ${res.status}`);
});

test('an API method without a handler is still 405, not 413', async () => {
  const res = await send({
    path: '/api/forecast',
    method: 'PUT',
    write: (req) => req.end('{}'),
  });
  assert.equal(res.status, 405);
});
