// Shared by the chat channels (Telegram, Slack): one agent run for a message from outside.
// No connected apps (the message is outside input), web search on, plain short answers.
import * as run from './run.js';

export function channelAgent(where) {
  return {
    name: 'SCALVS.ai',
    role: `Assistant in a ${where} chat`,
    instructions: `You are answering in a ${where} chat. Be brief and concrete. Use plain text, no Markdown tables.`,
    tools: ['Web search'],
  };
}

// Channel replies are sent from ctx.waitUntil, which Cloudflare cancels about 30 s after the
// response: the run gets 25 s, then the person is told it took too long.
export const CHANNEL_RUN_MS = 25000;
const TOO_LONG = "Sorry, that took too long to answer here. Try a shorter question, or use scalvs.app for longer research.";

/** Run the channel agent on a message; always returns text (an error is explained, not thrown). */
export async function channelAnswer(env, task, where, { timeoutMs = CHANNEL_RUN_MS } = {}) {
  const abort = new AbortController();
  const req = new Request('https://scalvs.internal/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: channelAgent(where), task, mode: 'auto', stream: false }),
    signal: abort.signal,
  });
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => { abort.abort(); resolve(null); }, timeoutMs); });
  try {
    const res = await Promise.race([run.POST(req, env), late]);
    if (!res) return TOO_LONG;
    const data = await res.json();
    if (res.ok && data.output) return String(data.output);
    return `Sorry, that didn't work: ${data.error || `error ${res.status}`}`;
  } catch (e) {
    if (abort.signal.aborted) return TOO_LONG;
    return `Sorry, that didn't work: ${String(e?.message || e).slice(0, 200)}`;
  } finally {
    clearTimeout(timer);
  }
}

// Duplicate filtering in the channels uses KV get-then-put: not atomic and eventually consistent
// across locations, so a retry landing elsewhere within about a minute can rarely be answered twice.

/** Cut text to max characters without splitting a surrogate pair. */
export function cutAt(text, max) {
  if (text.length <= max) return max;
  const c = text.charCodeAt(max - 1);
  return c >= 0xd800 && c <= 0xdbff ? max - 1 : max;
}
