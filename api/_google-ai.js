// Google AI (Gemini API free tier) provider for SCALVS.ai and METATRON.
// Uses a Google AI Studio key (GEMINI_API_KEY or GOOGLE_API_KEY) from the
// theinfinitumcorp@gmail.com AI Studio project: NOT Vertex AI, NOT paid.
// Model choice is "auto/best": the model list is fetched (cached ~6 h) and ranked
// per tier; a failing model is cooled down and the next ranked one is tried, and
// when Google is exhausted the caller falls through to its existing providers.
// The key stays on the server; clients never see it. Never log or print it.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const GOOGLE_CHAT_URL = `${BASE}/openai/chat/completions`;
export const GOOGLE_MODELS_URL = `${BASE}/models`;
export const STATIC_FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest'];

const LIST_TTL_MS = 6 * 3600 * 1000;
const GEO_COOLDOWN_MS = 3600 * 1000;
const MAX_ATTEMPTS = 4;

export const googleKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
export const hasGoogleAi = () => Boolean(googleKey());

export class GoogleUnavailable extends Error {}

// ---- state (per isolate) ----
let listCache = null; // { at, ids }
const cooldowns = new Map(); // model -> until (ms)
let hostUntil = 0;

export function resetGoogleAiState() { listCache = null; cooldowns.clear(); hostUntil = 0; }

const cool = (model, ms) => cooldowns.set(model, Date.now() + ms);
const isCool = (model) => (cooldowns.get(model) || 0) > Date.now();

// ---- ranking ----
const EXCLUDE = /(embed|tts|image|audio|live|robotics|computer-use|aqa|imagen|veo|vision-only|learnlm|-latest$)/;

function parse(id) {
  const stable = !/(preview|exp|experimental)/.test(id);
  let m = id.match(/^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)(?:-|$)/);
  if (m) return { id, family: m[2], version: parseFloat(m[1]), size: 0, stable };
  m = id.match(/^gemma-(\d+(?:\.\d+)?)-(\d+)b/);
  if (m) return { id, family: 'gemma', version: parseFloat(m[1]), size: parseInt(m[2], 10), stable };
  return null;
}

const byBest = (a, b) => (b.stable - a.stable) || (b.version - a.version) || (b.size - a.size);

export function rankModels(ids, tier = 'smart') {
  const parsed = ids.map((id) => String(id).replace(/^models\//, ''))
    .filter((id) => !EXCLUDE.test(id)).map(parse).filter(Boolean);
  const of = (family) => parsed.filter((p) => p.family === family).sort(byBest).map((p) => p.id);
  const order = tier === 'fast'
    ? [of('flash-lite'), of('flash'), of('gemma')]
    : [of('pro'), of('flash'), of('gemma')];
  return [...new Set(order.flat())];
}

function overrideFor(tier) {
  return (tier === 'fast' ? process.env.GEMINI_FAST_MODEL : process.env.GEMINI_SMART_MODEL) || '';
}

function fallbackList() {
  try {
    const list = JSON.parse(process.env.GEMINI_MODELS_JSON || '');
    if (Array.isArray(list) && list.length) return list.map(String);
  } catch { /* use static */ }
  return STATIC_FALLBACK_MODELS;
}

export async function listModels(signal) {
  if (listCache && Date.now() - listCache.at < LIST_TTL_MS) return listCache.ids;
  try {
    const res = await globalThis.fetch(`${GOOGLE_MODELS_URL}?pageSize=200`, {
      headers: { 'x-goog-api-key': googleKey() },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error('list failed');
    const data = await res.json();
    const ids = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name).replace(/^models\//, ''));
    if (!ids.length) throw new Error('empty list');
    listCache = { at: Date.now(), ids };
    return ids;
  } catch {
    return null;
  }
}

export async function candidates(tier = 'smart', signal) {
  const pinned = overrideFor(tier);
  const ids = await listModels(signal);
  const ranked = ids ? rankModels(ids, tier) : fallbackList();
  return [...new Set([pinned, ...ranked].filter(Boolean))];
}

// ---- calling ----
function retryAfterMs(res, fallback) {
  const v = Number(res.headers?.get?.('retry-after'));
  return Number.isFinite(v) && v > 0 ? Math.min(v * 1000, 3600 * 1000) : fallback;
}

/**
 * POST one OpenAI-style chat body to the best available Google model, failing
 * over across ranked models. Returns { res, model } with an ok Response (stream
 * not yet consumed when body.stream is true). Throws GoogleUnavailable when
 * Google cannot serve the call so the caller uses its other providers.
 */
export async function googleChat({ body, tier = 'smart', signal, timeoutMs = 60000 }) {
  if (!hasGoogleAi()) throw new GoogleUnavailable('no key');
  if (Date.now() < hostUntil) throw new GoogleUnavailable('google cooling down');
  const list = (await candidates(tier, signal)).filter((m) => !isCool(m)).slice(0, MAX_ATTEMPTS);
  if (!list.length) throw new GoogleUnavailable('no model available');
  for (const model of list) {
    if (signal?.aborted) throw new GoogleUnavailable('aborted');
    const guard = AbortSignal.timeout(timeoutMs);
    let res;
    try {
      res = await globalThis.fetch(GOOGLE_CHAT_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${googleKey()}` },
        signal: signal ? AbortSignal.any([signal, guard]) : guard,
        body: JSON.stringify({ ...body, model }),
      });
    } catch {
      cool(model, 30000);
      continue;
    }
    if (res.ok) return { res, model };
    const status = res.status;
    let text = '';
    try { text = (await res.text()).slice(0, 500); } catch { /* ignore */ }
    if (status === 400 && /location is not supported/i.test(text)) {
      hostUntil = Date.now() + GEO_COOLDOWN_MS; // Gemini API does not serve this region: fail over, do not route around
      throw new GoogleUnavailable('region not supported');
    }
    if (status === 401) { hostUntil = Date.now() + 600000; throw new GoogleUnavailable('key rejected'); }
    if (status === 429) cool(model, retryAfterMs(res, 60000));
    else if (status === 403 || status === 404) cool(model, 600000);
    else if (status >= 500) cool(model, retryAfterMs(res, 30000));
    // other 400s (e.g. a model without tool support): just try the next model
  }
  throw new GoogleUnavailable('all models failed');
}

/** A CONJURE-style `Complete` on Google first, then `fallback` (e.g. Workers AI) when Google cannot serve it. */
export function googleFirstComplete(fallback, tier = 'smart') {
  return async (system, user, opts = {}) => {
    if (hasGoogleAi()) {
      try {
        const { res } = await googleChat({ tier, body: { max_tokens: opts.maxTokens ?? 2000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] } });
        const data = await res.json();
        const text = String(data?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        if (text) return text;
      } catch { /* fall through */ }
    }
    if (!fallback) throw new Error('The model returned no text.');
    return fallback(system, user, opts);
  };
}
