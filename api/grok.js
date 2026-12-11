// Grok-style extras for SCALVS.ai, all on free backends (Workers AI + public web):
//   DeepSearch  web search -> read top pages -> answer with numbered citations
//   Think       a reasoning model; its <think> trace is returned separately
//   Vision      image attachments read by a multimodal model
//   Imagine     POST /api/imagine {prompt} -> {image: data URL}
//   Share       POST /api/share {title, task, steps} -> {id};  GET /api/share?id= -> snapshot

import { cfg, kv as vaultKv, randomId, readUpTo } from './_vault.js';
import { crawl, terms } from './_crawl.js';
import { stripElements, stripTags } from './_html.js';

export const THINK_MODEL = '@cf/qwen/qwq-32b';
export const VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
const UA = 'Mozilla/5.0 (compatible; SCALVS-DeepSearch/1.0; +https://scalvs.app)';
const strip = (html) => stripTags(stripElements(typeof html === 'string' ? html : '', 'script|style|noscript|svg|nav|footer|header'))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();


// Web search providers. Configured ones are tried in order: VEIL Search (VEIL_SEARCH_URL), Exa
// (EXA_API_KEY, startup credits; EXA_SEARCH=off disables; also the fallback when VEIL comes back thin), Brave Search API
// (BRAVE_SEARCH_API_KEY, free tier), Google Programmable Search (GOOGLE_CSE_KEY +
// GOOGLE_CSE_CX, 100 free queries a day), or a self-hosted SearXNG (SEARXNG_URL,
// open-source metasearch with format=json enabled). With none of them, or when
// they return too little, the keyless public APIs answer: Wikipedia, plus Hacker
// News (Algolia), whose stories link to articles across the web. DuckDuckGo's HTML
// page is no longer used: it answers automated requests with a bot challenge.
const httpsOnly = (hits) => hits.filter((r) => typeof r.url === 'string' && /^https:\/\//.test(r.url));
const getJson = async (url, init = {}) => {
  const res = await fetch(url, { ...init, headers: { 'user-agent': UA, accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // A search API answer is read up to 2 MB (a misbehaving or self-hosted engine can't fill
  // Worker memory); anything but a JSON object counts as no results.
  const text = await readUpTo(res, SEARCH_MAX);
  if (text.length >= SEARCH_MAX) throw new Error('Search answer too large');
  const data = JSON.parse(text);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
};
const SEARCH_MAX = 2_000_000;
// Result lists that aren't arrays count as empty; entries that aren't objects are skipped.
const list = (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : []);

async function braveSearch(query, limit, key) {
  const data = await getJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`, { headers: { 'x-subscription-token': key } });
  return httpsOnly(list(data.web?.results).map((r) => ({ title: strip(r.title || ''), url: r.url, snippet: strip(r.description || '') })));
}
async function googleSearch(query, limit, key, cx) {
  const data = await getJson(`https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&num=${Math.min(limit, 10)}&q=${encodeURIComponent(query)}`);
  return httpsOnly(list(data.items).map((r) => ({ title: strip(r.title || ''), url: r.link, snippet: strip(r.snippet || '') })));
}
async function searxngSearch(query, limit, base) {
  const data = await getJson(`${base.replace(/\/$/, '')}/search?format=json&q=${encodeURIComponent(query)}`);
  return httpsOnly(list(data.results).slice(0, limit).map((r) => ({ title: strip(r.title || ''), url: r.url, snippet: strip(r.content || '') })));
}
// VEIL Search (infinitumveil.app/api/search): Infinitum's own engine, VEILBot's index blended with
// the web APIs VEIL holds keys for. No key here; the query goes in the POST body, never a URL.
async function veilSearch(query, limit, url) {
  const data = await getJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: query }) });
  return httpsOnly(list(data.results).slice(0, limit * 2).map((r) => ({ title: strip(r.title || ''), url: r.url, snippet: strip(r.snippet || '') }))).slice(0, limit);
}
// Exa (exa.ai) web search: startup credits. The query goes in the POST body; highlights become snippets.
async function exaSearch(query, limit, key) {
  const data = await getJson('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ query, type: 'auto', numResults: Math.min(limit, 10), contents: { highlights: { numSentences: 2 } } }),
  });
  return httpsOnly(list(data.results).map((r) => ({
    title: strip(r.title || r.url || ''),
    url: r.url,
    snippet: strip((Array.isArray(r.highlights) && r.highlights.length ? r.highlights.join(' ') : typeof r.text === 'string' ? r.text : '').slice(0, 600)),
  }))).slice(0, limit);
}
const exaKey = (env) => (String(cfg(env, 'EXA_SEARCH') || '').toLowerCase() === 'off' ? '' : cfg(env, 'EXA_API_KEY') || '');
async function wikipediaSearch(query, limit) {
  const data = await getJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`);
  return list(data.query?.search).filter((r) => typeof r.title === 'string' && r.title).map((r) => ({ title: r.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`, snippet: strip(r.snippet || '') }));
}
// Algolia requires every word by default; optionalWords lets any keyword match, ranked.
async function hackerNewsSearch(query, limit) {
  const q = encodeURIComponent(query);
  const data = await getJson(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=${limit * 2}&query=${q}&optionalWords=${q}`);
  const seen = new Set();
  return httpsOnly(list(data.hits).filter((h) => typeof h.url === 'string' && h.url && !seen.has(h.url) && seen.add(h.url))
    .map((h) => ({ title: strip(h.title || ''), url: h.url, snippet: '' }))).slice(0, limit);
}

export function searchEngine(env) {
  if (/^https:\/\//.test(cfg(env, 'VEIL_SEARCH_URL') || '')) return 'veil';
  if (exaKey(env)) return 'exa';
  if (cfg(env, 'BRAVE_SEARCH_API_KEY')) return 'brave';
  if (cfg(env, 'GOOGLE_CSE_KEY') && cfg(env, 'GOOGLE_CSE_CX')) return 'google';
  if (cfg(env, 'SEARXNG_URL')) return 'searxng';
  return 'open';
}

export async function searchWeb(query, limit = 6, env = {}) {
  const engine = searchEngine(env);
  try {
    const hits = engine === 'veil' ? await veilSearch(query, limit, cfg(env, 'VEIL_SEARCH_URL'))
      : engine === 'exa' ? await exaSearch(query, limit, exaKey(env))
      : engine === 'brave' ? await braveSearch(query, limit, cfg(env, 'BRAVE_SEARCH_API_KEY'))
      : engine === 'google' ? await googleSearch(query, limit, cfg(env, 'GOOGLE_CSE_KEY'), cfg(env, 'GOOGLE_CSE_CX'))
      : engine === 'searxng' ? await searxngSearch(query, limit, cfg(env, 'SEARXNG_URL'))
      : [];
    if (hits.length >= 3) return hits;
  } catch { /* fall back to Exa, then the keyless APIs */ }
  // VEIL (or another engine) came back thin: Exa next, when a key is set.
  if (engine !== 'exa' && exaKey(env)) {
    try {
      const hits = await exaSearch(query, limit, exaKey(env));
      if (hits.length >= 3) return hits;
    } catch { /* fall back to the keyless APIs */ }
  }
  // Keyword search engines: a full sentence finds little, its keywords find more.
  const keywords = terms(query).slice(0, 8).join(' ') || query;
  const [wiki, hn] = await Promise.all([
    wikipediaSearch(keywords, limit).catch(() => []),
    hackerNewsSearch(keywords, Math.ceil(limit / 2)).catch(() => []),
  ]);
  const out = [];
  for (let i = 0; out.length < limit && i < limit; i++) {
    if (wiki[i]) out.push(wiki[i]);
    if (hn[i] && out.length < limit) out.push(hn[i]);
  }
  return out;
}

// Searches, crawls the top pages (robots.txt-aware, see _crawl.js) and returns
// sources with the passages that best match the question.
// `signal`: Stop / a closed tab ends the crawl too.
export async function deepSearch(env, query, { signal } = {}) {
  const sources = await crawl({ env, question: query, depth: 'quick', search: searchWeb, signal });
  return sources.map((s) => ({ title: s.title, url: s.url, snippet: s.snippet, text: s.excerpt }));
}

export function sourcesBlock(sources) {
  return sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n');
}
export function sourcesFooter(sources) {
  return sources.length ? `\n\n---\n**Sources**\n${sources.map((s, i) => `${i + 1}. [${s.title.replace(/[[\]]/g, '')}](${s.url})`).join('\n')}` : '';
}

// Splits a reasoning model's "<think>…</think>answer" output.
export function splitThinking(text = '') {
  const m = text.match(/^\s*(?:<think>)?([\s\S]*?)<\/think>\s*([\s\S]*)$/);
  if (m) return { thinking: m[1].trim(), answer: m[2].trim() };
  // Opened and never closed (the model ran out of tokens while thinking): all of it is thinking,
  // there is no answer, rather than the raw tag and reasoning shown as one.
  const open = text.match(/^\s*<think>([\s\S]*)$/);
  return open ? { thinking: open[1].trim(), answer: '' } : { thinking: '', answer: text.trim() };
}

// Accepts only small inline image data URLs. Base64 wrapped over several lines (some encoders do)
// is joined; anything else that is not base64 is refused, so every model gets a well-formed URL
// (the Claude path splits it into media type and data, and failed the whole run on a mismatch).
const IMAGE_URL = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
export function cleanImages(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((d) => typeof d === 'string' && d.length < 2_800_000 && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(d))
    .map((d) => d.replace(/\s+/g, ''))
    .filter((d) => IMAGE_URL.test(d))
    .slice(0, 4);
}

export async function imagine(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  const prompt = String(body?.prompt || '').trim().slice(0, 2000);
  if (!prompt) return json({ error: 'Describe the image you want.' }, 400);
  if (!env.AI) return json({ error: 'Image generation is not configured.' }, 503);
  try {
    const out = await env.AI.run(IMAGE_MODEL, { prompt, steps: 6 });
    if (!out?.image) return json({ error: 'No image came back. Please retry.' }, 502);
    return json({ image: `data:image/jpeg;base64,${out.image}`, model: IMAGE_MODEL });
  } catch (err) {
    // The account's shared free Workers AI allowance (api/_ai-budget.js) is used up for today.
    if (err?.name === 'FreeAllowanceUsed') return json({ error: err.message }, 429);
    return json({ error: 'Image generation failed. Please retry.' }, 502);
  }
}

// Shared conversations live in KV for 90 days. Anyone with the link can read.
const SHARE_TTL = 60 * 60 * 24 * 90;
const SHARE_MAX_IMAGES = 4_000_000;
const SHARE_MAX_BODY = 13_000_000; // 8 steps × (1.5 MB image + 40k chars) + task, as the client may send
const SHARE_IMAGE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]*$/;
export async function share(request, env) {
  const kv = vaultKv(env);
  if (request.method === 'GET') {
    const id = new URL(request.url).searchParams.get('id') || '';
    if (!/^[A-Za-z0-9_-]{10,40}$/.test(id)) return json({ error: 'Bad link' }, 400);
    const raw = await kv.get(`share:${id}`);
    let snap = null;
    try { snap = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null; } catch { snap = null; }
    return snap ? json(snap) : json({ error: 'This shared chat was not found or has expired.' }, 404);
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'Forbidden' }, 403);
  // A request bigger than anything the client sends is refused before it is read; what is
  // stored is smaller still (~4 MB of images plus text, far under the KV value limit).
  if (Number(request.headers.get('content-length')) > SHARE_MAX_BODY) return json({ error: 'This chat is too large to share.' }, 413);
  // A chunked upload has no content-length: read at most one byte past the limit to tell.
  const text = await readUpTo(request, SHARE_MAX_BODY + 1);
  if (text.length > SHARE_MAX_BODY) return json({ error: 'This chat is too large to share.' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  let imageBudget = SHARE_MAX_IMAGES;
  const snap = {
    title: String(body?.title || '').slice(0, 200),
    task: String(body?.task || '').slice(0, 6000),
    steps: (Array.isArray(body?.steps) ? body.steps : []).slice(0, 8).map((s) => {
      // Raster images only (an SVG data URL can carry script), and ~4 MB in total per snapshot.
      let image;
      if (typeof s?.image === 'string' && SHARE_IMAGE.test(s.image) && s.image.length < 1_500_000 && s.image.length <= imageBudget) {
        image = s.image; imageBudget -= s.image.length;
      }
      return { name: String(s?.name || 'Agent').slice(0, 80), output: String(s?.output || '').slice(0, 40000), image };
    }),
    createdAt: Date.now(),
  };
  if (!snap.task || !snap.steps.length) return json({ error: 'Nothing to share yet.' }, 400);
  const id = randomId(12);
  await kv.put(`share:${id}`, JSON.stringify(snap), { expirationTtl: SHARE_TTL });
  return json({ id });
}
