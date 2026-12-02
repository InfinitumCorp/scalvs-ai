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

/** Run the channel agent on a message; always returns text (an error is explained, not thrown). */
export async function channelAnswer(env, task, where) {
  const req = new Request('https://scalvs.internal/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: channelAgent(where), task, mode: 'auto', stream: false }),
  });
  try {
    const res = await run.POST(req, env);
    const data = await res.json();
    if (res.ok && data.output) return String(data.output);
    return `Sorry, that didn't work: ${data.error || `error ${res.status}`}`;
  } catch (e) {
    return `Sorry, that didn't work: ${String(e?.message || e).slice(0, 200)}`;
  }
}
