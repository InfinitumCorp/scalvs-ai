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
const ZERO_QUOTA_MS = 24 * 3600 * 1000;
export const STREAM_BODY_MS = 180 * 1000; // a streamed answer may take this long once it has started
const MAX_ATTEMPTS = 6;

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
const EXCLUDE = /(embed|tts|image|nano-banana|lyria|omni|transcribe|audio|live|robotics|computer-use|antigravity|deep-research|customtools|aqa|imagen|veo|vision-only|learnlm)/;

function parse(id) {
  const stable = !/(preview|exp|experimental)/.test(id);
  let m = id.match(/^gemini-4-(argon|carbon|hydrogen|neon)$/);
  if (m) return { id, family: 'g4', version: 4, size: 0, stable };
  m = id.match(/^gemini-(pro|flash-lite|flash)-latest$/); // alias: ranks after versioned models
  if (m) return { id, family: m[1], version: -1, size: 0, stable };
  m = id.match(/^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)(?:-|$)/);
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
  const gemma = of('gemma'); // newest, biggest first (gemma-4-31b-it before gemma-4-26b-a4b-it)
  const gemmaSmall = parsed.filter((p) => p.family === 'gemma')
    .sort((a, b) => (b.version - a.version) || (a.size - b.size)).map((p) => p.id);
  const g4 = parsed.filter((p) => p.family === 'g4').map((p) => p.id).sort();
  const [flash, pro, lite] = [of('flash'), of('pro'), of('flash-lite')];
  const head = (l) => l.slice(0, 1);
  // Spec order first (one newest model per step), then every remaining model as extra fallbacks.
  const order = tier === 'fast'
    ? [head(lite), lite.filter((m) => /-latest$/.test(m)), head(gemmaSmall), head(gemma), head(flash), lite, gemma, flash, pro]
    : [g4, head(flash), head(pro), head(gemma), head(lite), head(gemmaSmall), flash, pro, lite, gemma];
  return [...new Set(order.flat())];
}

// ---- Gemma "<thought>" stripping ----
const OPEN = /^\s*<(thought|think)>/;
export function stripThought(text) {
  let s = String(text ?? '');
  for (;;) {
    const m = s.match(/^\s*<(thought|think)>[\s\S]*?<\/\1>\s*/);
    if (!m) return s;
    s = s.slice(m[0].length);
  }
}

// Streaming: buffer until we know the reply does not open with a thought block, or until it closes.
export function makeThoughtStripper() {
  let buf = ''; let done = false;
  return {
    push(t) {
      if (done) return t;
      buf += t;
      const lead = buf.replace(/^\s+/, '');
      if (OPEN.test(buf)) {
        const out = stripThought(buf);
        if (out === buf) return ''; // still inside the block
        done = true; buf = ''; return out;
      }
      if (lead === '' || '<thought>'.startsWith(lead) || '<think>'.startsWith(lead)) return '';
      done = true; const out = buf; buf = ''; return out;
    },
    flush() { const out = stripThought(buf); buf = ''; done = true; return out; },
  };
}

// Wrap an OK Gemma response so its leading <thought>/<think> block never reaches the caller.
async function cleanGemma(res, stream) {
  const headers = new Headers(res.headers); headers.delete('content-length');
  if (!stream) {
    // A 200 that is not a JSON object is a failed model, not a crash: null lets the caller try the next one.
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') return null;
    const choices = Array.isArray(data.choices) ? data.choices : [];
    for (const c of choices) if (typeof c?.message?.content === 'string') c.message.content = stripThought(c.message.content);
    return new Response(JSON.stringify(data), { status: 200, headers });
  }
  const enc = new TextEncoder(); const dec = new TextDecoder();
  const strip = makeThoughtStripper(); let tail = '';
  const sse = (o) => enc.encode('data: ' + JSON.stringify(o) + '\n\n');
  // Text the stripper still holds goes out before [DONE]: readers stop at [DONE].
  let flushed = false;
  const release = (ctl) => {
    if (flushed) return;
    flushed = true;
    const v = strip.flush();
    if (v) ctl.enqueue(sse({ choices: [{ delta: { content: v } }] }));
  };
  const handle = (raw, ctl) => {
    const line = raw.replace(/\r$/, '');
    const m = line.match(/^data:\s*(.*)$/);
    if (m && m[1].trim() === '[DONE]') release(ctl);
    let c = null;
    if (m && m[1].trim() !== '[DONE]') { try { c = JSON.parse(m[1]); } catch { c = null; } }
    const t = c?.choices?.[0]?.delta?.content;
    if (typeof t !== 'string') { if (line) ctl.enqueue(enc.encode(line + '\n\n')); return; }
    const v = strip.push(t);
    if (v) { c.choices[0].delta.content = v; ctl.enqueue(sse(c)); }
  };
  const out = res.body.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      tail += dec.decode(chunk, { stream: true });
      const lines = tail.split('\n'); tail = lines.pop();
      for (const line of lines) handle(line, ctl);
    },
    flush(ctl) {
      // A last line without a newline (often `data: [DONE]`) is still handled.
      tail += dec.decode();
      if (tail.trim()) handle(tail, ctl);
      tail = '';
      release(ctl);
    },
  }));
  return new Response(out, { status: 200, headers });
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
    const ids = (Array.isArray(data?.models) ? data.models : [])
      .filter((m) => typeof m?.name === 'string' && m.name && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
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
export async function googleChat({ body, tier = 'smart', signal, timeoutMs = 60000, key = googleKey(), models = null }) {
  if (!key) throw new GoogleUnavailable('no key');
  if (Date.now() < hostUntil) throw new GoogleUnavailable('google cooling down');
  const list = (models?.length ? models : await candidates(tier, signal)).filter((m) => !isCool(m)).slice(0, MAX_ATTEMPTS);
  if (!list.length) throw new GoogleUnavailable('no model available');
  for (const model of list) {
    if (signal?.aborted) throw new GoogleUnavailable('aborted');
    // timeoutMs bounds the wait for the answer to start. A streamed answer then gets
    // STREAM_BODY_MS to finish: with one fixed timer, a slow model streaming past
    // timeoutMs was cut off mid-answer.
    const guard = new AbortController();
    const arm = (ms) => {
      const t = setTimeout(() => guard.abort(new DOMException('The model took too long', 'TimeoutError')), ms);
      t?.unref?.(); // never keeps a Node process (tests) alive
      return t;
    };
    let timer = arm(timeoutMs);
    let res;
    try {
      res = await globalThis.fetch(GOOGLE_CHAT_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal: signal ? AbortSignal.any([signal, guard.signal]) : guard.signal,
        body: JSON.stringify({ ...body, model }),
      });
    } catch {
      clearTimeout(timer);
      // Stop or a closed tab says nothing about the model: don't bench it for everyone else.
      if (signal?.aborted) throw new GoogleUnavailable('aborted');
      cool(model, 30000);
      continue;
    }
    if (res.ok && body.stream) { clearTimeout(timer); timer = arm(Math.max(timeoutMs, STREAM_BODY_MS)); }
    if (res.ok) {
      const out = /^gemma/.test(model) ? await cleanGemma(res, Boolean(body.stream)) : res;
      if (out) return { res: out, model };
      cool(model, 30000);
      continue;
    }
    const status = res.status;
    let text = '';
    try { text = (await res.text()).slice(0, 500); } catch { /* ignore */ }
    if (status === 400 && /location is not supported/i.test(text)) {
      hostUntil = Date.now() + GEO_COOLDOWN_MS; // Gemini API does not serve this region: fail over, do not route around
      throw new GoogleUnavailable('region not supported');
    }
    if (status === 401) { hostUntil = Date.now() + 600000; throw new GoogleUnavailable('key rejected'); }
    if (status === 429) {
      // Free tier has no quota for this model (limit 0 / plan+billing): do not retry for a day.
      const zero = /limit:\s*0\b|check your plan and billing/i.test(text);
      cool(model, zero ? ZERO_QUOTA_MS : retryAfterMs(res, 60000));
    } else if (status === 403 || status === 404) cool(model, 600000);
    else if (status >= 500) cool(model, 60000); // e.g. 503 "high demand"
    // other 400s (e.g. a model without tool support): just try the next model
  }
  throw new GoogleUnavailable('all models failed');
}

/** Message content as text: a string as-is, an array of parts joined, anything else empty (never "[object Object]"). */
function completionText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

/** A CONJURE-style `Complete` on Google first, then `fallback` (e.g. Workers AI) when Google cannot serve it. */
export function googleFirstComplete(fallback, tier = 'smart') {
  return async (system, user, opts = {}) => {
    if (hasGoogleAi()) {
      try {
        const { res } = await googleChat({ tier, body: { max_tokens: opts.maxTokens ?? 2000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] } });
        const data = await res.json();
        const text = completionText(data?.choices?.[0]?.message?.content).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        if (text) return text;
      } catch { /* fall through */ }
    }
    if (!fallback) throw new Error('The model returned no text.');
    return fallback(system, user, opts);
  };
}
