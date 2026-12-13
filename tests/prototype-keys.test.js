// Words like "constructor" are inherited by every object. Looked up in a plain
// table with untrusted input, they must count as unknown.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, extract } from '../api/_crawl.js';
import { calculate } from '../api/plugins.js';
import { handle } from '../api/google.js';

const KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

test('page text keeps unknown entities named like Object properties', () => {
  assert.equal(decodeEntities('a &constructor; b &Constructor; &amp;'), 'a &constructor; b &Constructor; &');
  const page = extract('<html><head><title>T &constructor;</title></head><body><p>A paragraph that is long enough to keep &constructor; here.</p></body></html>', 'https://example.com/');
  assert.equal(page.title, 'T &constructor;');
  assert.deepEqual(page.paragraphs, ['A paragraph that is long enough to keep &constructor; here.']);
});

test('the calculator does not treat "constructor" as a constant or function', () => {
  assert.throws(() => calculate('constructor(2)*3'), /Unknown name constructor/);
  assert.throws(() => calculate('constructor'), /Unknown name constructor/);
});

test('Google connect and disconnect refuse connector names inherited from Object', async () => {
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  for (const name of ['constructor', 'toString', '__proto__']) {
    const res = await handle(new Request(`https://scalvs.test/api/google/connect?connector=${name}`));
    assert.equal(res.status, 400, `connect ${name}`);
  }
  for (const connector of ['constructor', '__proto__', ['gmail'], { toString: 1 }]) {
    const res = await handle(new Request('https://scalvs.test/api/google/disconnect', {
      method: 'POST',
      headers: { origin: 'https://scalvs.test', 'content-type': 'application/json' },
      body: JSON.stringify({ connector }),
    }));
    assert.equal(res.status, 400, `disconnect ${JSON.stringify(connector)}`);
  }
});
