import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, robotsAllows } from '../api/_crawl.js';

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
