// Pages from the open web must be cleaned in linear time: a crafted page or robots.txt
// used to take minutes of CPU in a backtracking regex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elements, firstInner, stripComments, stripElements, stripTags } from '../api/_html.js';
import { extract, robotsAllows } from '../api/_crawl.js';

const fast = (what, fn) => {
  const started = performance.now();
  fn();
  const ms = performance.now() - started;
  assert.ok(ms < 1500, `${what} took ${Math.round(ms)} ms`);
};

test('elements with a closing tag are removed; unclosed ones and the text around them stay', () => {
  assert.equal(stripElements('a<nav x="1">menu</NAV >b<script>s</script>c<footer>open', 'nav|script|footer'), 'a b c<footer>open');
  assert.equal(firstInner('<head><title lang="en">Hi</title></head>', 'title'), 'Hi');
  assert.equal(firstInner('<title>never closed', 'title'), '');
  assert.equal([...elements('<a>1</a><a>2</a>', 'a')].length, 2);
  assert.equal(stripComments('a<!-- x -->b<!-- open'), 'a b<!-- open');
  assert.equal(stripTags('<p>x</p> 1 < 2'), ' x  1 < 2');
});

test('extract still reads the article, its title and its links', () => {
  const para = 'This sentence is long enough to be kept as a paragraph of the article. ';
  const page = extract(`<html><head><title>T</title><meta name="description" content="D"></head><body><nav><a href="/nav">Navigation</a></nav>
    <article><h1>Head</h1><p>${para.repeat(30)}</p><a class="x" href="/next">Next page</a></article></body></html>`, 'https://example.com/a');
  assert.equal(page.title, 'T');
  assert.equal(page.description, 'D');
  assert.deepEqual(page.links, [{ url: 'https://example.com/next', text: 'Next page' }]);
  assert.match(page.paragraphs.join(' '), /long enough to be kept/);
});

test('a page of unclosed tags is extracted quickly', () => {
  for (const piece of ['<nav ', '<meta ', '<article>', '<main>', '<body>', '<a href="x">', '<!--', '<title>', '<h1>', '<time ', '<', '<svg>x']) {
    const html = piece.repeat(Math.ceil(450_000 / piece.length));
    fast(JSON.stringify(piece), () => extract(html, 'https://example.com/'));
  }
});

test('robots wildcards match without backtracking', () => {
  const rule = (path) => [{ allow: false, path }];
  assert.equal(robotsAllows(rule('/private'), '/private/x'), false);
  assert.equal(robotsAllows(rule('/*.pdf$'), '/a/b.pdf'), false);
  assert.equal(robotsAllows(rule('/*.pdf$'), '/a/b.pdf?x=1'), true);
  assert.equal(robotsAllows(rule('/a*/c'), '/abc/c/d'), false);
  assert.equal(robotsAllows(rule('/a*/c'), '/abc/d'), true);
  assert.equal(robotsAllows(rule('/exact$'), '/exact'), false);
  assert.equal(robotsAllows(rule('/exact$'), '/exactly'), true);
  assert.equal(robotsAllows(rule('/*ab*ab$'), '/ab'), true);
  assert.equal(robotsAllows(rule('/a.b?c'), '/a.b?c=1'), false);
  assert.equal(robotsAllows(rule('/a.b'), '/aXb'), true);
  fast('stars', () => assert.equal(robotsAllows(rule(`/${'*a'.repeat(30)}*b`), `/${'a'.repeat(5000)}`), true));
});
