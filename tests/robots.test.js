import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, robotsAllows, fetchPage } from '../api/_crawl.js';

// The path as the crawler asks about it: percent-encoded by URL.
const allows = (txt, path) => {
  const u = new URL(path, 'https://example.com');
  return robotsAllows(parseRobots(txt), u.pathname + u.search);
};
const star = (rule) => `User-agent: *\nDisallow: ${rule}`;

test('robots: rules written with non-ASCII characters or spaces match the encoded path', () => {
  assert.equal(allows(star('/café/'), '/café/menu'), false);
  assert.equal(allows(star('/поиск'), '/поиск?q=1'), false);
  assert.equal(allows(star('/my files/'), '/my files/a'), false);
  assert.equal(allows(star('/café/'), '/cafe/menu'), true);
});

test('robots: percent-encoding is compared the same way on both sides', () => {
  assert.equal(allows(star('/caf%c3%a9'), '/caf%C3%A9'), false);
  assert.equal(allows(star('/%7Ejoe/'), '/~joe/x'), false);
  assert.equal(allows(star('/~joe/'), '/%7ejoe/x'), false);
  // An encoded slash or star is not the plain character.
  assert.equal(allows(star('/a%2Fb'), '/a/b'), true);
  assert.equal(allows(star('/a%2Ab'), '/axxb'), true);
});

test('robots: lines ending in a bare CR are still read', () => {
  assert.equal(allows('User-agent: *\rDisallow: /private\r', '/private/a'), false);
});

test('robots: a group naming the crawler with a version applies to it', () => {
  const txt = 'User-agent: SCALVS-Search/1.0\nDisallow: /\n\nUser-agent: *\nDisallow:';
  assert.equal(allows(txt, '/a'), false);
});

test('robots: an empty user-agent line does not replace the "*" group', () => {
  const txt = 'User-agent:\nDisallow:\n\nUser-agent: *\nDisallow: /private';
  assert.equal(allows(txt, '/private/a'), false);
});

// The text as a network delivers it: in pieces.
const inPieces = (text) => {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({ pull(c) { if (at >= bytes.length) c.close(); else c.enqueue(bytes.slice(at, at += 16 * 1024)); } });
};

// Serves `robots` as every site's robots.txt, and a small page for everything else.
async function fetchWithRobots(t, origin, robots, path) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => (String(url).endsWith('/robots.txt')
    ? new Response(inPieces(robots), { headers: { 'content-type': 'text/plain' } })
    : new Response('<title>Page</title><p>A paragraph that is long enough to be kept.</p>', { headers: { 'content-type': 'text/html' } }));
  return fetchPage(`${origin}${path}`, {});
}

// Comment lines filling exactly `bytes` bytes.
const filler = (bytes) => `${'#'.repeat(99)}\n`.repeat(Math.floor(bytes / 100)) + '\n'.repeat(bytes % 100);
const ROBOTS_CAP = 500 * 1024;

test('robots: at least the first 500 KiB of the file are read', async (t) => {
  const head = 'User-agent: *\n';
  const rule = 'Disallow: /private\n';
  const txt = head + filler(ROBOTS_CAP - head.length - rule.length) + rule;
  const page = await fetchWithRobots(t, 'https://big-robots.example.com', txt, '/private/a');
  assert.equal(page.blocked, 'robots');
});

test('robots: a line cut off by the size limit is ignored, not read as a shorter rule', async (t) => {
  const head = 'User-agent: *\nDisallow: /private\n';
  const kept = 'Disallow: /'; // all of "Disallow: /old-archive" that fits under the limit
  const txt = head + filler(ROBOTS_CAP - head.length - kept.length) + 'Disallow: /old-archive\n';
  const page = await fetchWithRobots(t, 'https://cut-robots.example.com', txt, '/docs');
  assert.equal(page.blocked, undefined);
  assert.equal(page.title, 'Page');
  assert.equal((await fetchPage('https://cut-robots.example.com/private/a', {})).blocked, 'robots');
});

// Serves robots.txt with whatever status `robots.status` holds at the time, and counts the asks.
function stubRobotsStatus(t, robots) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => {
    if (!String(url).endsWith('/robots.txt')) return new Response('<title>Page</title>', { headers: { 'content-type': 'text/html' } });
    robots.asked += 1;
    return new Response('', { status: robots.status });
  };
}

test('robots: a rate-limited or failing robots.txt means the site is not read', async (t) => {
  stubRobotsStatus(t, { status: 429, asked: 0 });
  assert.equal((await fetchPage('https://busy-robots.example.com/a', {})).blocked, 'robots');
  stubRobotsStatus(t, { status: 503, asked: 0 });
  assert.equal((await fetchPage('https://down-robots.example.com/a', {})).blocked, 'robots');
  stubRobotsStatus(t, { status: 404, asked: 0 });
  assert.equal((await fetchPage('https://no-robots.example.com/a', {})).title, 'Page');
});

test('robots: a temporary failure is asked about again after a few minutes, not an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const robots = { status: 429, asked: 0 };
  stubRobotsStatus(t, robots);
  const read = () => fetchPage('https://recovering-robots.example.com/a', {});
  assert.equal((await read()).blocked, 'robots');
  robots.status = 404;
  t.mock.timers.tick(60_000);
  assert.equal((await read()).blocked, 'robots');
  assert.equal(robots.asked, 1);
  t.mock.timers.tick(5 * 60_000);
  assert.equal((await read()).title, 'Page');
  assert.equal(robots.asked, 2);
});

// Answers robots.txt with whatever `robots` does at the time, and a small page for everything else.
function stubRobots(t, robots) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => (String(url).endsWith('/robots.txt')
    ? robots()
    : new Response('<title>Page</title>', { headers: { 'content-type': 'text/html' } }));
}

test('robots: a robots.txt that times out or breaks off means the site is not read, for now', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const failures = {
    timeout: () => { throw new DOMException('timed out', 'TimeoutError'); },
    network: () => { throw new TypeError('fetch failed'); },
    'broken-body': () => new Response(new ReadableStream({ pull(c) { c.error(new TypeError('terminated')); } })),
  };
  for (const [name, failure] of Object.entries(failures)) {
    stubRobots(t, failure);
    const read = () => fetchPage(`https://${name}-robots.example.com/a`, {});
    assert.equal((await read()).blocked, 'robots', name);
    stubRobots(t, () => new Response('', { status: 404 }));
    t.mock.timers.tick(5 * 60_000 + 1);
    assert.equal((await read()).title, 'Page', name);
  }
});

test('robots: a redirect the crawler will not follow counts as no robots.txt', async (t) => {
  const redirect = (location) => () => new Response(null, { status: 301, headers: { location } });
  stubRobots(t, redirect('http://plain.example.com/robots.txt'));
  assert.equal((await fetchPage('https://plain-redirect-robots.example.com/a', {})).title, 'Page');
  stubRobots(t, redirect('https://loop.example.com/robots.txt'));
  assert.equal((await fetchPage('https://loop-redirect-robots.example.com/a', {})).title, 'Page');
});
