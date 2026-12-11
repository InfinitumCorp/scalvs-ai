// One entry point for every configured LLM: Google (priority 10, from GEMINI_API_KEY) plus any
// providers added by configuration (AI_PROVIDERS_JSON / AI_PROVIDERS_FILE, see _ai-registry.js).
// providerChat() takes the repo's neutral OpenAI-style body and returns { res, model, provider }
// with an OpenAI-shaped Response (JSON or SSE), failing over provider by provider and model by
// model with cool-downs. When it throws AiUnavailable the caller uses its legacy providers.
import { GoogleUnavailable, STREAM_BODY_MS, googleChat, googleKey, hasGoogleAi } from './_google-ai.js';
import { loadProviders, parseProviders } from './_ai-registry.js';
import { stripThink } from './_resilience.js';
import { toAnthropicBody, fromAnthropicMessage, fromAnthropicStream } from './_ai-anthropic.js';

export const AiUnavailable = GoogleUnavailable;
export const GOOGLE_PRIORITY = 10;
const LIST_TTL_MS = 6 * 3600 * 1000;
const ZERO_QUOTA_MS = 24 * 3600 * 1000;
const NOT_CHAT = /(embed|tts|image|audio|whisper|moderation|rerank|transcribe|imagen|veo|dall-e|stable-diffusion)/i;

const cooldowns = new Map(); const lists = new Map(); let cache = null;
export function resetProviderState() { cooldowns.clear(); lists.clear(); cache = null; }
const cool = (k, ms) => cooldowns.set(k, Date.now() + ms);
const isCool = (k) => (cooldowns.get(k) || 0) > Date.now();
const keyOf = (p) => (p.apiKeyEnv ? process.env[p.apiKeyEnv] || '' : '');
// Providers that need a key but have none are off; keyless ones (local Ollama) omit apiKeyEnv.
const ready = (p) => p.enabled && (!p.apiKeyEnv || keyOf(p));

async function registry() {
  if (!cache) cache = await loadProviders();
  return cache;
}

/** Sync check used by callers deciding whether a live model exists at all. */
export function hasAiProviders() {
  if (hasGoogleAi()) return true;
  // The file is read lazily: until then assume it may name a provider (an empty or unreadable file,
  // e.g. on Workers with no filesystem, just falls through). Once read, answer from what it held.
  if (process.env.AI_PROVIDERS_FILE) return cache ? cache.some(ready) : true;
  return parseProviders(process.env.AI_PROVIDERS_JSON).some(ready);
}

/** Providers in call order: lower priority first; ties keep config order (Google first). */
export async function orderedProviders() {
  const all = [...(await registry()).filter(ready)];
  const gem = all.filter((p) => p.kind === 'gemini');
  const list = all.filter((p) => p.kind !== 'gemini');
  const google = gem[0] || (hasGoogleAi() ? { name: 'google', kind: 'gemini', priority: GOOGLE_PRIORITY, smart: 'auto', fast: 'auto' } : null);
  const chain = [...(google ? [{ ...google, priority: gem[0]?.priority ?? GOOGLE_PRIORITY }] : []), ...list];
  return chain.map((p, i) => [p, i]).sort((a, b) => a[0].priority - b[0].priority || a[1] - b[1]).map(([p]) => p);
}

async function discover(p, signal) {
  const hit = lists.get(p.name);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.ids;
  try {
    const res = await globalThis.fetch(`${p.baseUrl}/models`, { headers: headersFor(p), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json();
    const ids = (data.data || data.models || []).map((m) => String(m.id ?? m.name ?? '').replace(/^models\//, '')).filter((id) => id && !NOT_CHAT.test(id));
    lists.set(p.name, { at: Date.now(), ids });
    return ids;
  } catch { return []; }
}

function headersFor(p) {
  const key = keyOf(p);
  const auth = p.kind === 'anthropic' ? (key ? { 'x-api-key': key } : {}) : (key ? { authorization: `Bearer ${key}` } : {});
  return { 'content-type': 'application/json', ...(p.kind === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}), ...p.headers, ...auth };
}

async function modelsFor(p, tier, signal) {
  const want = tier === 'fast' ? p.fast : p.smart;
  if (want !== 'auto') return want;
  const ids = await discover(p, signal);
  return tier === 'fast' ? [...ids].reverse() : ids; // provider order is its own "best first"; fast tries the tail first
}

const retryAfter = (res, d) => { const v = Number(res.headers?.get?.('retry-after')); return Number.isFinite(v) && v > 0 ? Math.min(v * 1000, 3600000) : d; };

// The body of a non-streamed 200, parsed; null when it is not JSON or the read fails. The read
// is bounded by the call's own signal (fetch was given it), so a stalled body still times out.
async function answerJson(res) {
  try { return JSON.parse(await res.text()); } catch { return null; }
}

async function callCustom(p, body, tier, signal, timeoutMs) {
  const models = (await modelsFor(p, tier, signal)).filter((m) => !isCool(`${p.name}:${m}`)).slice(0, 4);
  if (!models.length) throw new AiUnavailable(`${p.name}: no model available`);
  for (const model of models) {
    if (signal?.aborted) throw new AiUnavailable('aborted');
    // As for Google: timeoutMs bounds the wait for the answer to start, and a streamed answer then
    // gets STREAM_BODY_MS to finish (one fixed timer cut slow answers off mid-stream).
    const guard = new AbortController(); const k = `${p.name}:${model}`;
    const arm = (ms) => {
      const t = setTimeout(() => guard.abort(new DOMException('The model took too long', 'TimeoutError')), ms);
      t?.unref?.(); // never keeps a Node process (tests) alive
      return t;
    };
    const timer = arm(timeoutMs);
    let res;
    try {
      res = await globalThis.fetch(p.kind === 'anthropic' ? `${p.baseUrl}/messages` : `${p.baseUrl}/chat/completions`, {
        method: 'POST', headers: headersFor(p), signal: signal ? AbortSignal.any([signal, guard.signal]) : guard.signal,
        body: JSON.stringify(p.kind === 'anthropic' ? toAnthropicBody(body, model) : { ...body, model }),
      });
    } catch {
      clearTimeout(timer);
      if (signal?.aborted) throw new AiUnavailable('aborted'); // the caller left; the model did nothing wrong
      cool(k, 30000); continue;
    }
    if (res.ok && body.stream) {
      clearTimeout(timer); arm(Math.max(timeoutMs, STREAM_BODY_MS));
      return { res: p.kind === 'anthropic' ? fromAnthropicStream(res, model) : res, model, provider: p.name };
    }
    if (res.ok) {
      // A 200 that is not an answer (an HTML error page from a proxy, or a JSON error object some
      // OpenAI-compatible gateways send with 200) used to pass as an empty answer, or broke the
      // tool loop with no failover. Treat it like a failed call: cool this model, try the next.
      const data = await answerJson(res);
      clearTimeout(timer);
      const ok = p.kind === 'anthropic' ? Array.isArray(data?.content) && data.type !== 'error' : Array.isArray(data?.choices) && data.choices.length > 0;
      if (!ok) {
        if (signal?.aborted) throw new AiUnavailable('aborted');
        cool(k, 60000); continue;
      }
      return { res: new Response(JSON.stringify(p.kind === 'anthropic' ? fromAnthropicMessage(data, model) : data), { status: 200, headers: { 'content-type': 'application/json' } }), model, provider: p.name };
    }
    let text = ''; try { text = (await res.text()).slice(0, 500); } catch { /* ignore */ }
    if (res.status === 401) { cool(`${p.name}:*`, 600000); throw new AiUnavailable(`${p.name}: key rejected`); }
    if (res.status === 429) cool(k, /limit:\s*0\b|check your plan and billing|insufficient_quota/i.test(text) ? ZERO_QUOTA_MS : retryAfter(res, 60000));
    else if (res.status === 403 || res.status === 404) cool(k, 600000);
    else if (res.status >= 500) cool(k, 60000);
  }
  throw new AiUnavailable(`${p.name}: all models failed`);
}

export async function providerChat({ body, tier = 'smart', signal, timeoutMs = 60000 }) {
  for (const p of await orderedProviders()) {
    if (isCool(`${p.name}:*`)) continue;
    try {
      if (p.kind === 'gemini') {
        const models = (tier === 'fast' ? p.fast : p.smart);
        const g = await googleChat({ body, tier, signal, timeoutMs, key: keyOf(p) || googleKey(), models: Array.isArray(models) ? models : null });
        return { ...g, provider: p.name };
      }
      return await callCustom(p, body, tier, signal, timeoutMs);
    } catch (e) { if (!(e instanceof AiUnavailable)) throw e; }
  }
  throw new AiUnavailable('no provider could serve the request');
}

/** CONJURE-style `Complete`: configured providers first, then `fallback`. */
export function aiFirstComplete(fallback, tier = 'smart') {
  return async (system, user, opts = {}) => {
    if (hasAiProviders()) {
      try {
        const { res } = await providerChat({ tier, body: { max_tokens: opts.maxTokens ?? 2000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] } });
        const text = stripThink((await res.json())?.choices?.[0]?.message?.content);
        if (text) return text;
      } catch { /* fall through */ }
    }
    if (!fallback) throw new Error('The model returned no text.');
    return fallback(system, user, opts);
  };
}
