// Workers AI backend for SCALVS.ai. Used when no ANTHROPIC_API_KEY is set but the
// Worker has an AI binding (wrangler.jsonc "ai"), so the app runs live on the
// Cloudflare account without anyone handling a provider key.

export const DEFAULT_WORKERS_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export const workersAiModel = () => process.env.WORKERS_AI_MODEL || DEFAULT_WORKERS_AI_MODEL;

export const hasWorkersAi = (env) => Boolean(env?.AI && typeof env.AI.run === 'function');

// Text out of a non-streaming Workers AI result (legacy {response} or OpenAI-style choices).
export function resultText(result) {
  if (typeof result === 'string') return result;
  if (typeof result?.response === 'string') return result.response;
  if (result?.response && typeof result.response === 'object') return JSON.stringify(result.response);
  const choice = result?.choices?.[0];
  return asText(choice?.message?.content) || asText(choice?.text);
}

// Model text as a string: a plain string, or the text parts of a content list
// ([{type:'text',text}]); anything else (null, numbers, objects) is no text.
function asText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

// A CONJURE `Complete` backed by Workers AI.
export function workersAiComplete(env, model = workersAiModel()) {
  return async (system, user, opts = {}) => {
    const result = await env.AI.run(model, {
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: opts.maxTokens ?? 2000,
    });
    const text = resultText(result).trim();
    if (!text) throw new Error('The model returned no text.');
    return text;
  };
}

// Token text from one Workers AI stream event (legacy {response} or OpenAI-style delta).
function deltaText(data) {
  if (typeof data?.response === 'string') return data.response;
  const choice = data?.choices?.[0];
  return asText(choice?.delta?.content) || asText(choice?.text);
}

// Re-emit a Workers AI SSE stream in the client's minimal format (same as relayStream in run.js):
//   data: {"type":"text","text":"..."} ... then {"type":"done",...} or a terminal {"type":"error",...}
export function relayWorkersAiStream(stream, model) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const send = (controller, obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
  const body = new ReadableStream({
    async start(controller) {
      const reader = stream.getReader();
      let buffer = '';
      let sawText = false;
      let finished = false;
      let failed = null;
      let usage = null;
      // One SSE event; true once the model said [DONE].
      const handle = (block) => {
        const line = block.split('\n').find((l) => l.startsWith('data:'));
        if (!line) return false;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return true;
        let data;
        try { data = JSON.parse(payload); } catch { return false; }
        if (!data || typeof data !== 'object') return false; // data: null is not an event (it ended the stream as interrupted)
        if (data.usage) usage = data.usage;
        const text = deltaText(data);
        if (text) {
          if (text.trim()) sawText = true;
          send(controller, { type: 'text', text });
        }
        return false;
      };
      try {
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) {
            // The stream ended right after its last event, without the blank line: still use it.
            if (buffer.trim()) handle(buffer.replace(/\r\n?/g, '\n'));
            finished = true;
            break;
          }
          // Normalize after joining, so a CRLF split across two chunks still counts.
          buffer = (buffer + (typeof value === 'string' ? value : decoder.decode(value, { stream: true }))).replace(/\r\n/g, '\n');
          let cut;
          while (!finished && (cut = buffer.indexOf('\n\n')) >= 0) {
            finished = handle(buffer.slice(0, cut));
            buffer = buffer.slice(cut + 2);
          }
        }
        if (!sawText) failed = 'The model returned no text. Please retry.';
      } catch {
        failed = 'The model stream was interrupted. Please retry.';
      }
      reader.cancel().catch(() => {});
      try {
        send(controller, failed ? { type: 'error', error: failed } : { type: 'done', model, usage });
        controller.close();
      } catch { /* client already disconnected */ }
    },
    cancel() { stream.cancel?.().catch?.(() => {}); },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}
