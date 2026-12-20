// Web crawler for SCALVS Search (Perplexity-style answers) and DeepSearch.
//
//   search results -> fetch pages in parallel -> keep the main content ->
//   rank passages against the question -> (Pro) follow the best links one hop
//
// Polite by design: it identifies itself (CRAWLER_UA), obeys robots.txt
// (RFC 9309, agent token "scalvs-search", falling back to "*"), only fetches
// public https pages (checkUrl), caps each page's size and the whole crawl's
// time, and caches extracted pages so repeat questions don't refetch.
// Page text is data for the model, never instructions.

import { checkUrl } from './_vault.js';
import { elements, firstInner, stripComments, stripElements, stripTags } from './_html.js';

export const CRAWLER_UA = 'Mozilla/5.0 (compatible; SCALVS-Search/1.0; +https://scalvs.app/#/search)';
export const ROBOTS_AGENT = 'scalvs-search';
const MAX_BYTES = 450_000;       // HTML read per page (the rest is cut off; keeps CPU low)
const MAX_TEXT = 60_000;         // extracted text kept per page
const ROBOTS_MAX_BYTES = 500 * 1024; // RFC 9309: read at least 500 KiB of robots.txt
const CACHE_SECONDS = 6 * 3600;  // extracted pages, per Cloudflare colo
const ROBOTS_TTL_MS = 3600_000;
const ROBOTS_RETRY_MS = 5 * 60_000; // a rate-limited or failing robots.txt is asked for again sooner
const MAX_REDIRECTS = 5;         // RFC 9309 asks for at least five on robots.txt
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------- text helpers

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•',
};
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    const name = e.toLowerCase();
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : m;
  });
}
const squash = (s) => s.replace(/\s+/g, ' ').trim();
// Strip tags, decode, then strip again: escaped markup (&lt;a href…&gt;) decodes into tags.
const TAG = /<\/?[a-z][a-z0-9-]*(?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*\s*\/?>?/gi;
const textOf = (html) => squash(decodeEntities(stripTags(html)).replace(TAG, ' '));

const STOP = new Set(('a an and are as at be but by can could did do does for from had has have how i if in into is it its '
  + 'me my no not of on or our so than that the their them then there these they this to too was we were what when where '
  + 'which who whom why will with would you your about after all also any been before being between both each few more '
  + 'most other over same should some such only own very just now out up down off again further once here s t don').split(' '));

export function terms(text) {
  return String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w));
}

export function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|ref_src)/i.test(k)) u.searchParams.delete(k);
    return u.toString().replace(/\/$/, '');
  } catch { return url; }
}
export const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// ---------------------------------------------------------------- extraction

function metaTags(html) {
  const out = {};
  for (const tag of html.match(/<meta\b[^<>]*>/gi) || []) {
    if (tag.length > 4000) continue; // the attribute scan below is quadratic on one huge word
    const attrs = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
    const name = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (name && attrs.content != null && !(name in out)) out[name] = squash(decodeEntities(attrs.content));
  }
  return out;
}

const DROP = 'script|style|noscript|svg|template|iframe|object|form|nav|footer|header|aside|button|select|textarea|dialog|menu';
const BLOCK = /<\/?(p|div|section|article|main|li|h[1-6]|br|hr|tr|td|th|blockquote|pre|dd|dt|table|ul|ol|figure|figcaption|summary|details)\b[^<>]*>/gi;

function longest(html, tag) {
  let best = '';
  for (const el of elements(html, tag)) {
    if (el.innerEnd - el.openEnd > best.length) best = html.slice(el.openEnd, el.innerEnd);
  }
  return best;
}

// Everything between the opening <body> and the last </body>.
function bodyOf(html) {
  const open = /<body\b[^<>]*>/i.exec(html);
  if (!open) return '';
  const from = open.index + open[0].length;
  let to = -1;
  for (const m of html.matchAll(/<\/body>/gi)) to = m.index;
  return to >= from ? html.slice(from, to) : '';
}

// HTML -> { title, description, site, published, paragraphs[], links[] }
export function extract(html, url) {
  html = stripComments(String(html).slice(0, MAX_BYTES));
  const meta = metaTags(html.slice(0, 60_000));
  const titleTag = textOf(firstInner(html, 'title'));
  const body = stripElements(html, DROP);
  // Main content: the longest <article>, else <main>, else <body>, else everything.
  const article = longest(body, 'article');
  const mainEl = article.length > 1500 ? article : (longest(body, 'main') || bodyOf(body) || body);
  const content = mainEl.length > 400 ? mainEl : body;

  const links = [];
  for (const el of elements(content, 'a')) {
    if (links.length >= 150) break;
    const attr = content.slice(el.start, Math.min(el.openEnd, el.start + 4000)).match(/href\s*=\s*["']([^"'#][^"']*)["']/i);
    if (!attr) continue;
    try {
      const href = new URL(decodeEntities(attr[1]), url);
      const text = textOf(content.slice(el.openEnd, el.innerEnd));
      if (href.protocol === 'https:' && text.length >= 4) links.push({ url: href.toString(), text: text.slice(0, 160) });
    } catch { /* bad href */ }
  }

  const paragraphs = [];
  let total = 0;
  let last = '';
  for (const raw of content.replace(BLOCK, '\n').split('\n')) {
    const line = textOf(raw);
    if (line.length < 30 || line === last) continue;
    paragraphs.push(line);
    last = line;
    total += line.length;
    if (total > MAX_TEXT) break;
  }
  const h1 = textOf(firstInner(content, 'h1'));
  return {
    title: (meta['og:title'] || titleTag || h1 || siteOf(url)).slice(0, 300),
    description: (meta['og:description'] || meta.description || '').slice(0, 500),
    site: (meta['og:site_name'] || siteOf(url)).slice(0, 80),
    published: meta['article:published_time'] || meta['datepublished'] || meta['date'] || (html.match(/<time\b[^<>]*datetime=["']([^"']+)/i) || [])[1] || '',
    paragraphs,
    links,
  };
}

function extractText(text, url) {
  const paragraphs = String(text).slice(0, MAX_TEXT).split(/\n\s*\n/).map(squash).filter((p) => p.length >= 30);
  return { title: siteOf(url), description: '', site: siteOf(url), published: '', paragraphs, links: [] };
}

// ---------------------------------------------------------------- passage ranking (BM25)

// Groups paragraphs into ~400-900 character passages, scores them against the
// query terms with BM25, and returns the best ones in reading order.
export function rankPassages(paragraphs, queryTerms, maxChars = 1600) {
  const passages = [];
  let cur = '';
  for (const p of paragraphs) {
    cur = cur ? `${cur} ${p}` : p;
    if (cur.length >= 400) { passages.push(cur.slice(0, 1200)); cur = ''; }
  }
  if (cur) passages.push(cur);
  if (!passages.length) return { excerpt: '', score: 0 };

  const q = [...new Set(queryTerms)];
  const docs = passages.map((p) => terms(p));
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
  const df = Object.fromEntries(q.map((t) => [t, docs.filter((d) => d.includes(t)).length]));
  const N = docs.length;
  const scored = docs.map((d, i) => {
    // No prototype: a page or question word like "constructor" must start from nothing.
    const tf = Object.create(null);
    for (const w of d) if (Object.hasOwn(df, w)) tf[w] = (tf[w] || 0) + 1;
    let s = 0;
    for (const t of q) {
      if (!tf[t]) continue;
      const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
      s += idf * ((tf[t] * 2.2) / (tf[t] + 1.2 * (0.25 + 0.75 * (d.length / avg))));
    }
    return { i, s: s + (i === 0 ? 0.2 : 0) }; // a page's lead usually summarises it
  });
  const picked = [];
  let used = 0;
  for (const { i } of [...scored].sort((a, b) => b.s - a.s)) {
    if (used + passages[i].length > maxChars && picked.length) break;
    picked.push(i);
    used += passages[i].length;
  }
  picked.sort((a, b) => a - b);
  return {
    excerpt: picked.map((i) => passages[i]).join('\n').slice(0, maxChars),
    score: Math.max(...scored.map((x) => x.s)),
  };
}

// ---------------------------------------------------------------- robots.txt

// Rules and paths are compared percent-encoded the same way (RFC 9309 2.2.2): raw non-ASCII and
// unsafe characters encoded, encoded unreserved characters decoded, hex digits in upper case.
const utf8 = new TextEncoder();
const percent = (ch) => Array.from(utf8.encode(ch), (b) => `%${b.toString(16).padStart(2, '0')}`).join('');
const robotsForm = (s) => s
  .replace(/[^\x21-\x7e]|["<>`{}]/gu, percent)
  .replace(/%([0-9a-f]{2})/gi, (m, hex) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9._~-]/.test(ch) ? ch : m.toUpperCase();
  });

export function parseRobots(txt, agent = ROBOTS_AGENT) {
  const groups = [];
  let g = null;
  let lastWasAgent = false;
  for (const raw of String(txt).split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent) { g = { agents: [], rules: [] }; groups.push(g); }
      g.agents.push(value.toLowerCase().split(/[\s/]/)[0]); // the product token, without a version
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (g && (field === 'allow' || field === 'disallow')) g.rules.push({ allow: field === 'allow', path: robotsForm(value) });
    }
  }
  const mine = groups.filter((x) => x.agents.some((a) => a && a !== '*' && agent.startsWith(a)));
  const chosen = mine.length ? mine : groups.filter((x) => x.agents.includes('*'));
  return chosen.flatMap((x) => x.rules).filter((r) => r.path);
}

// "*" matches anything, a final "$" anchors the end. Matched piece by piece, not as a regex: a
// rule like /*a*a*a*a*b made the regex backtrack for minutes, and any site can publish one.
function ruleMatches(rule, path) {
  const anchored = rule.endsWith('$');
  const [first, ...rest] = (anchored ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(first)) return false;
  let at = first.length;
  for (let i = 0; i < rest.length; i++) {
    if (anchored && i === rest.length - 1) return path.length - rest[i].length >= at && path.endsWith(rest[i]);
    const found = path.indexOf(rest[i], at);
    if (found < 0) return false;
    at = found + rest[i].length;
  }
  return !anchored || at === path.length;
}

export function robotsAllows(rules, pathAndQuery) {
  const path = robotsForm(pathAndQuery);
  let best = null;
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

// GET with redirects followed here, one hop at a time: fetch would request a redirect's target
// before anything could check it, private and plain-http addresses included. Every address passes
// checkUrl (and `allow`, when given) before it is requested. { res, url }, or { blocked, url }.
// A redirect we refuse to follow throws with `unfollowed` set, unlike a failure to reach the site.
async function fetchPublic(url, env, init, allow) {
  let u = checkUrl(url, env);
  for (let hop = 0; ; hop++) {
    if (allow && !(await allow(u))) return { blocked: true, url: u.toString() };
    const res = await fetch(u.toString(), { ...init, redirect: 'manual' });
    const location = REDIRECTS.has(res.status) && res.headers.get('location');
    if (!location) return { res, url: u.toString() };
    res.body?.cancel().catch(() => {});
    try {
      if (hop >= MAX_REDIRECTS) throw new Error('too many redirects');
      u = checkUrl(new URL(location, u).toString(), env);
    } catch (err) {
      throw Object.assign(err, { unfollowed: true });
    }
  }
}

const robotsMem = new Map();
async function robotsRules(origin, env) {
  const hit = robotsMem.get(origin);
  if (hit && Date.now() < hit.until) return hit.rules;
  let rules;
  let unreachable = false; // RFC 9309: unreachable means disallow
  try {
    const { res } = await fetchPublic(`${origin}/robots.txt`, env, { headers: { 'user-agent': CRAWLER_UA }, signal: AbortSignal.timeout(2500) });
    if (res.ok) rules = parseRobots(await readCapped(res, ROBOTS_MAX_BYTES, { wholeLines: true })); // never the whole body
    else {
      res.body?.cancel().catch(() => {});
      unreachable = res.status >= 500 || res.status === 429; // 429 is "not now", not "no rules"
      rules = [];                                            // other 4xx: no rules
    }
  } catch (err) {
    unreachable = !err?.unfollowed; // timeout, network error or a body that broke off
    rules = [];
  }
  if (unreachable) rules = [{ allow: false, path: '/' }];
  if (robotsMem.size > 500) robotsMem.clear();
  robotsMem.set(origin, { rules, until: Date.now() + (unreachable ? ROBOTS_RETRY_MS : ROBOTS_TTL_MS) });
  return rules;
}

// ---------------------------------------------------------------- fetching

const cacheKey = (url) => `https://crawl-cache.scalvs.app/v1?u=${encodeURIComponent(url)}`;
async function cached(url) {
  try {
    const res = await globalThis.caches?.default?.match(cacheKey(url));
    const page = res ? await res.json() : null;
    // A corrupt entry (a string, number, array) is a miss, not a page to spread into a result.
    return page && typeof page === 'object' && !Array.isArray(page) ? page : null;
  } catch { return null; }
}
function remember(url, page, waitUntil) {
  try {
    const put = globalThis.caches?.default?.put(cacheKey(url), new Response(JSON.stringify(page), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${CACHE_SECONDS}` },
    }));
    if (put && waitUntil) waitUntil(put.catch(() => {}));
  } catch { /* no cache here (Node) */ }
}

// The body up to `max` bytes (cancels the rest), decoded with the charset the server names.
// With `wholeLines`, a line cut off by the limit is dropped: half a robots.txt rule is another rule.
export async function readCapped(res, max = MAX_BYTES, { wholeLines = false } = {}) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size > max) { reader.cancel().catch(() => {}); break; }
  }
  const buf = new Uint8Array(Math.min(size, max));
  let at = 0;
  for (const c of chunks) { buf.set(c.subarray(0, buf.length - at), at); at += c.length; if (at >= buf.length) break; }
  let end = buf.length;
  if (wholeLines && size > max) while (end && buf[end - 1] !== 10 && buf[end - 1] !== 13) end--;
  const charset = (res.headers.get('content-type') || '').match(/charset=["']?([\w-]+)/i)?.[1] || 'utf-8';
  const body = buf.subarray(0, end);
  try { return new TextDecoder(charset).decode(body); } catch { return new TextDecoder().decode(body); }
}

// Wikipedia articles come as plain text from its API: the polite route, and far
// cheaper than parsing a 1-2 MB article page.
async function wikipediaPage(u, timeoutMs) {
  const lang = u.hostname.split('.')[0];
  const title = decodeURIComponent(u.pathname.slice('/wiki/'.length));
  const api = `https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exsectionformat=plain&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(title)}`;
  const res = await fetch(api, { headers: { 'user-agent': CRAWLER_UA, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const page = (await res.json())?.query?.pages?.[0];
  if (!page?.extract) throw new Error('no article');
  const paragraphs = page.extract.slice(0, MAX_TEXT).split('\n').map(squash).filter((p) => p.length >= 30);
  return { url: u.toString(), title: page.title, description: '', site: 'Wikipedia', published: '', paragraphs, links: [] };
}
const isWikipediaArticle = (u) => /^[a-z-]+\.wikipedia\.org$/.test(u.hostname) && u.pathname.startsWith('/wiki/') && !/^\/wiki\/\w+:/.test(u.pathname);

// One page -> extracted content, or { error } / { blocked: 'robots' }.
export async function fetchPage(url, env, { timeoutMs = 6000, waitUntil } = {}) {
  let u;
  try { u = checkUrl(url, env); } catch (err) { return { url, error: err.message }; }
  const hit = await cached(u.toString());
  if (hit) return { ...hit, cached: true };
  if (isWikipediaArticle(u)) {
    try {
      const page = await wikipediaPage(u, timeoutMs);
      remember(u.toString(), page, waitUntil);
      return page;
    } catch { /* fall through to the page itself */ }
  }
  // Asked for the page and again for each redirect target, which may be on another site.
  const allowed = async (to) => robotsAllows(await robotsRules(to.origin, env), to.pathname + to.search);
  try {
    const { res, url: finalUrl, blocked } = await fetchPublic(u.toString(), env, {
      headers: { 'user-agent': CRAWLER_UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.8', 'accept-language': 'en;q=0.9,*;q=0.5' },
      signal: AbortSignal.timeout(timeoutMs),
    }, allowed);
    if (blocked) return { url: finalUrl, blocked: 'robots' };
    if (!res.ok) { res.body?.cancel().catch(() => {}); return { url: finalUrl, error: `HTTP ${res.status}` }; }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const isHtml = /html|xml/.test(type) || !type;
    if (!isHtml && !type.startsWith('text/plain')) { res.body?.cancel().catch(() => {}); return { url: finalUrl, error: `unsupported ${type.split(';')[0]}` }; }
    const raw = await readCapped(res);
    const page = { url: finalUrl, ...(isHtml ? extract(raw, finalUrl) : extractText(raw, finalUrl)) };
    remember(u.toString(), page, waitUntil);
    return page;
  } catch (err) {
    return { url: u.toString(), error: err?.name === 'TimeoutError' ? 'timed out' : (err?.message || 'failed') };
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ---------------------------------------------------------------- the crawl

export const DEPTHS = {
  quick: { perQuery: 8, pages: 6, follow: 0, excerpt: 1600, sources: 6, budgetMs: 10_000 },
  pro: { perQuery: 8, pages: 9, follow: 3, excerpt: 2200, sources: 10, budgetMs: 20_000 },
};

// search(query, limit, env) -> [{ title, url, snippet }]  (see grok.js searchWeb)
// Returns sources best-first: { title, url, site, snippet, excerpt, published, read, via }.
export async function crawl({ env, question, queries, depth = 'quick', search, onStatus = () => {}, waitUntil }) {
  const cfg = DEPTHS[depth] || DEPTHS.quick;
  const qs = [...new Set((queries?.length ? queries : [question]).map((q) => String(q).trim()).filter(Boolean))].slice(0, 4);
  const deadline = Date.now() + cfg.budgetMs;
  const left = () => Math.max(1500, Math.min(6000, deadline - Date.now()));
  const qTerms = terms([question, ...qs].join(' '));

  onStatus({ stage: 'searching', queries: qs });
  const lists = await Promise.all(qs.map((q) => search(q.slice(0, 300), cfg.perQuery, env).catch(() => [])));
  const seen = new Set();
  const hits = [];
  for (let i = 0; i < cfg.perQuery; i++) {
    for (const list of lists) {
      const h = list[i];
      if (!h?.url) continue;
      const k = normalizeUrl(h.url);
      if (seen.has(k)) continue;
      seen.add(k);
      hits.push({ ...h, rank: hits.length, via: 'search' });
    }
  }
  if (!hits.length) return [];

  const toRead = hits.slice(0, cfg.pages);
  onStatus({ stage: 'reading', count: toRead.length, sites: toRead.map((h) => siteOf(h.url)) });
  const pages = await mapLimit(toRead, 6, (h) => fetchPage(h.url, env, { timeoutMs: left(), waitUntil }));
  const results = toRead.map((h, i) => ({ hit: h, page: pages[i] }));

  // Pro: follow the links whose anchor text and path best match the question, one hop.
  if (cfg.follow && Date.now() < deadline - 3000) {
    const candidates = [];
    for (const { page } of results) {
      for (const link of page?.links || []) {
        const k = normalizeUrl(link.url);
        if (seen.has(k)) continue;
        const words = new Set(terms(`${link.text} ${new URL(link.url).pathname.replace(/[-_/]/g, ' ')}`));
        const score = qTerms.filter((t) => words.has(t)).length;
        if (score >= 2) candidates.push({ url: link.url, title: link.text, snippet: '', score, k });
      }
    }
    const follow = [];
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      if (follow.length >= cfg.follow) break;
      if (seen.has(c.k)) continue;
      seen.add(c.k);
      follow.push({ ...c, rank: hits.length + follow.length, via: 'link' });
    }
    if (follow.length) {
      onStatus({ stage: 'following', count: follow.length, sites: follow.map((h) => siteOf(h.url)) });
      const more = await mapLimit(follow, 3, (h) => fetchPage(h.url, env, { timeoutMs: left(), waitUntil }));
      follow.forEach((h, i) => results.push({ hit: h, page: more[i] }));
    }
  }

  const unique = [...new Set(qTerms)];
  const sources = results.map(({ hit, page }) => {
    const read = Boolean(page?.paragraphs?.length);
    const ranked = read ? rankPassages(page.paragraphs, qTerms, cfg.excerpt) : { excerpt: '', score: 0 };
    const snippet = hit.snippet || page?.description || '';
    const title = (read && page.title) || hit.title || siteOf(hit.url);
    const excerpt = ranked.excerpt || snippet;
    // How much of the question this page covers matters more than one word repeated.
    const words = new Set(terms(`${title} ${excerpt}`));
    const coverage = unique.length ? unique.filter((t) => words.has(t)).length / unique.length : 0;
    return {
      title,
      url: (read && page.url) || hit.url,
      site: (read && page.site) || siteOf(hit.url),
      snippet: snippet.slice(0, 300),
      excerpt,
      published: read ? page.published : '',
      read,
      via: hit.via,
      coverage,
      score: coverage * 4 + Math.min(ranked.score, 10) * 0.2 + Math.max(0, 1 - hit.rank * 0.1) - (hit.via === 'link' ? 0.3 : 0),
    };
  }).filter((s) => s.excerpt);

  // Pages actually read come first, best-scoring first; search snippets fill in after.
  sources.sort((a, b) => (b.read - a.read) || (b.score - a.score));
  const seenUrl = new Set();
  const deduped = sources.filter((s) => { const k = normalizeUrl(s.url); if (seenUrl.has(k)) return false; seenUrl.add(k); return true; });
  // Drop barely-related pages when there are enough good ones.
  const relevant = deduped.filter((s) => s.coverage >= 0.3);
  return (relevant.length >= 3 ? relevant : deduped)
    .slice(0, cfg.sources)
    .map(({ score, coverage, ...s }) => s);
}
