// Keyless open-weight models for SCALVS.ai: any OpenAI-compatible server the
// operator runs — Ollama (default), llama.cpp, vLLM, LM Studio, or an internal
// gateway. Used when no ANTHROPIC_API_KEY and no Workers AI binding exist, so
// the app still runs live with zero provider keys. No UI changes: this is a
// drop-in third tier behind Claude and Workers AI, same shapes as _workers-ai.js.

//
// OpenClaw (https://github.com/openclaw/openclaw, MIT): when OPENCLAW_URL is set,
// this tier talks to an OpenClaw gateway's OpenAI-compatible endpoint instead and
// becomes SCALVS.ai's primary engine. OpenClaw runs the agent (its own tools,
// memory and model routing, including free local models via Ollama); SCALVS sends
// the agent brief and streams the answer back. See docs/openclaw.md.

import { parseUrls, poolFor, redactMessages } from './_resilience.js';

export const DEFAULT_OPEN_WEIGHTS_MODEL = 'qwen3:8b';
export const DEFAULT_OPENCLAW_AGENT = 'openclaw/default';

// OpenClaw gateway configured? (OPENCLAW_URL, e.g. http://127.0.0.1:18789/v1)
export const hasOpenClaw = () => Boolean(process.env.OPENCLAW_URL);

// OPEN_WEIGHTS_URL may list several interchangeable servers, comma-separated;
// requests fail over down the list (see _resilience.js).
export const openWeightsUrls = () => (hasOpenClaw()
  ? parseUrls(process.env.OPENCLAW_URL, ['http://127.0.0.1:18789/v1'])
  : parseUrls(process.env.OPEN_WEIGHTS_URL, ['http://localhost:11434/v1']));
export const openWeightsBaseUrl = () => openWeightsUrls()[0];

const intEnv = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};

// One call to the open-weight pool: retries with backoff, fails over between servers, trips a
// circuit breaker on a dead one, and strips credentials from the prompt first
// (OPEN_WEIGHTS_REDACT=off to disable).
export function openWeightsFetch(path, init = {}) {
  let body = init.body;
  if (process.env.OPEN_WEIGHTS_REDACT !== 'off' && typeof body === 'string') {
    try {
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed.messages)) {
        const { messages, count } = redactMessages(parsed.messages);
        if (count) body = JSON.stringify({ ...parsed, messages });
      }
    } catch { /* not JSON: send as is */ }
  }
  const pool = poolFor(openWeightsUrls(), { retries: intEnv('OPEN_WEIGHTS_RETRIES', 2), baseMs: intEnv('OPEN_WEIGHTS_RETRY_BASE_MS', 400) });
  return pool.fetch(path, { ...init, body });
}
// With OpenClaw the "model" is the agent target (openclaw/<agentId>); the provider
// model behind it is OpenClaw's choice unless OPENCLAW_MODEL overrides it.
// How long one model call may take. CPU-only servers reading OpenClaw's large
// agent prompt can need several minutes (OPEN_WEIGHTS_TIMEOUT_MS, default 120 s).
export const openWeightsTimeoutMs = () => intEnv('OPEN_WEIGHTS_TIMEOUT_MS', 120000) || 120000;

export const openWeightsModel = () => (hasOpenClaw()
  ? process.env.OPENCLAW_AGENT || DEFAULT_OPENCLAW_AGENT
  : process.env.OPEN_WEIGHTS_MODEL || DEFAULT_OPEN_WEIGHTS_MODEL);

// A key is never required (Ollama ignores it); set OPEN_WEIGHTS_KEY only for gateways that insist.
export const hasOpenWeights = () => Boolean(hasOpenClaw() || process.env.OPEN_WEIGHTS_URL || process.env.OPEN_WEIGHTS_MODEL);
// OpenClaw's gateway token (OPENCLAW_TOKEN) is full operator access to that
// gateway: keep it a Worker secret, never in the repo.
export const openWeightsHeaders = () => {
  if (hasOpenClaw()) {
    const token = process.env.OPENCLAW_TOKEN;
    const model = process.env.OPENCLAW_MODEL;
    return {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(model ? { 'x-openclaw-model': model } : {}),
    };
  }
  const key = process.env.OPEN_WEIGHTS_KEY;
  return { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
};

// Some servers inline the model's thinking; SCALVS only wants the answer.
export const stripThink = (text) => String(text ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();

// Text out of a non-streaming OpenAI-style result.
export function openWeightsResultText(result) {
  const choice = result?.choices?.[0];
  return stripThink(contentText(choice?.message?.content) || contentText(choice?.text));
}

// Message content is a string, or (OpenAI content parts) an array of strings / { text } parts. Anything
// else reads as empty instead of "[object Object]" becoming the answer.
function contentText(c) {
  if (typeof c === 'string') return c;
  if (typeof c === 'number') return String(c);
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

// One OpenAI-style request body for /chat/completions.
export function openWeightsBody(model, messages, opts = {}) {
  return {
    model: model || openWeightsModel(),
    max_tokens: opts.maxTokens ?? 2000,
    messages,
    ...(opts.images?.length ? { /* vision pass-through handled by callers today via Workers AI */ } : {}),
  };
}

// A non-streamed answer: POST /chat/completions -> { model, output }.
export async function openWeightsComplete(env, model = openWeightsModel(), opts = {}) {
  const res = await openWeightsFetch('/chat/completions', {
    method: 'POST',
    headers: openWeightsHeaders(),
    signal: AbortSignal.timeout(opts.timeoutMs ?? openWeightsTimeoutMs()),
    body: JSON.stringify(openWeightsBody(model, opts.messages ?? [], opts)),
  });
  if (!res.ok) throw new Error(`Open-weight model server error ${res.status}`);
  const data = await res.json().catch(() => null);
  const output = openWeightsResultText(data);
  if (!output) throw new Error('The model returned no text.');
  return { model, output };
}

// Re-emit an OpenAI SSE stream in the client's minimal format (same contract as
// relayStream in run.js and relayWorkersAiStream in _workers-ai.js):
//   data: {"type":"text","text":"..."} ... then {"type":"done",...} or {"type":"error",...}
// Keep partial reasoning delimiters between deltas, preserving answer whitespace.
function reasoningFilter() {
  let pending = '';
  let thinking = false;
  return (chunk, final = false) => {
    pending += chunk;
    let answer = '';
    for (;;) {
      const tag = thinking ? '</think>' : '<think>';
      const at = pending.indexOf(tag);
      if (at >= 0) {
        if (!thinking) answer += pending.slice(0, at);
        pending = pending.slice(at + tag.length);
        thinking = !thinking;
        continue;
      }
      let hold = 0;
      if (!final) {
        for (let size = 1; size < tag.length; size++) {
          if (pending.endsWith(tag.slice(0, size))) hold = size;
        }
      }
      if (!thinking) answer += pending.slice(0, pending.length - hold);
      pending = hold ? pending.slice(-hold) : '';
      return answer;
    }
  };
}

export function relayOpenWeightsStream(upstream, model) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.getReader();
  let cancelled = false;
  const send = (controller, obj) => {
    if (!cancelled) controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
  };
  return new ReadableStream({
    async start(controller) {
      let buffer = '';
      let sawText = false;
      let terminal = false;
      let usage = null;
      const filter = reasoningFilter();
      const emit = text => {
        if (!text) return;
        if (text.trim()) sawText = true;
        send(controller, { type: 'text', text });
      };
      const event = block => {
        const payload = block.split('\n').filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).replace(/^ /, '')).join('\n').trim();
        if (!payload) return;
        if (payload === '[DONE]') { terminal = true; return; }
        const data = JSON.parse(payload);
        if (!data || typeof data !== 'object') return;
        if (data.error) throw new Error('Upstream model error');
        if (data.usage) usage = data.usage;
        const choice = data.choices?.[0];
        const delta = choice?.delta?.content ?? choice?.text ?? '';
        if (typeof delta === 'string') emit(filter(delta));
      };
      try {
        while (!terminal && !cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // Normalize after concatenation so CRLF may straddle network chunks.
          buffer = buffer.replace(/\r\n/g, '\n');
          if (buffer.length > 1024 * 1024) throw new Error('Oversized stream event');
          let cut;
          while (!terminal && (cut = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            event(block);
          }
        }
        if (cancelled) return;
        if (!terminal) throw new Error('Interrupted stream');
        emit(filter('', true));
        send(controller, sawText
          ? { type: 'done', model, usage }
          : { type: 'error', error: 'The model returned no text. Please retry.' });
      } catch {
        send(controller, { type: 'error', error: 'The model stream was interrupted. Please retry.' });
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
        if (!cancelled) controller.close();
      }
    },
    async cancel(reason) {
      cancelled = true;
      await reader.cancel(reason).catch(() => {});
    },
  });
}
