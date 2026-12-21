// Anthropic Messages API <-> the repo's neutral (OpenAI chat) message / tool-call format.
// Used by custom providers of kind "anthropic" in api/_ai-providers.js. Keys never appear here.

// tool_use.input must be a JSON object: "null", "5" or "[1]" arguments read as no arguments.
const parseArgs = (a) => {
  let v = a;
  if (typeof a === 'string') { try { v = JSON.parse(a || '{}'); } catch { return {}; } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};

// Message content as plain text: strings pass through, arrays of parts keep their text parts,
// anything else (objects) reads as empty rather than "[object Object]".
const textOf = (c) => {
  if (typeof c === 'string') return c;
  if (typeof c === 'number' || typeof c === 'boolean') return String(c);
  if (!Array.isArray(c)) return '';
  return c.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
};

/** Neutral request body -> Anthropic Messages request body. */
export function toAnthropicBody(body, model) {
  const system = []; const messages = [];
  const push = (role, blocks) => {
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks); else messages.push({ role, content: blocks });
  };
  for (const m of body.messages || []) {
    if (m.role === 'system') { system.push(textOf(m.content)); continue; }
    if (m.role === 'tool') { push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content), ...(m.is_error ? { is_error: true } : {}) }]); continue; }
    const blocks = [];
    const text = textOf(m.content);
    if (text) blocks.push({ type: 'text', text });
    for (const c of m.tool_calls || []) blocks.push({ type: 'tool_use', id: c.id, name: c.function?.name, input: parseArgs(c.function?.arguments) });
    if (blocks.length) push(m.role === 'assistant' ? 'assistant' : 'user', blocks);
  }
  const out = { model, max_tokens: body.max_tokens ?? 2000, messages, ...(system.length ? { system: system.join('\n\n') } : {}) };
  if (body.stream) out.stream = true;
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.tools?.length) out.tools = body.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters || { type: 'object', properties: {} } }));
  else {
    // The tool loop's last request offers no tools, but the Messages API refuses a history with
    // tool calls unless they are declared: name them, and forbid calling any.
    const used = [...new Set(messages.flatMap((m) => m.content).filter((b) => b.type === 'tool_use').map((b) => b.name))];
    if (used.length) {
      out.tools = used.map((name) => ({ name, input_schema: { type: 'object', properties: {} } }));
      out.tool_choice = { type: 'none' };
    }
  }
  return out;
}

const STOP = { end_turn: 'stop', max_tokens: 'length', tool_use: 'tool_calls', stop_sequence: 'stop' };
// Own keys only: an unexpected stop_reason (even one naming an inherited property) maps to 'stop'.
const stopOf = (reason) => (typeof reason === 'string' && Object.hasOwn(STOP, reason) ? STOP[reason] : 'stop');

/** Anthropic Messages response JSON -> neutral chat completion JSON. */
export function fromAnthropicMessage(data, model) {
  const blocks = Array.isArray(data?.content) ? data.content.filter((b) => b && typeof b === 'object') : [];
  const tool_calls = blocks.filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
  const content = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  return {
    model: data?.model || model,
    choices: [{ index: 0, finish_reason: stopOf(data?.stop_reason), message: { role: 'assistant', content, ...(tool_calls.length ? { tool_calls } : {}) } }],
    usage: data?.usage ? { prompt_tokens: data.usage.input_tokens, completion_tokens: data.usage.output_tokens } : undefined,
  };
}

/** Anthropic SSE stream -> neutral `data: {choices:[{delta}]}` SSE stream (text and tool calls). */
export function fromAnthropicStream(res, model) {
  const NL = String.fromCharCode(10);
  const enc = new TextEncoder(); const dec = new TextDecoder();
  let tail = ''; let toolIndex = -1;
  const sse = (delta, finish = null) => enc.encode(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: finish }] })}${NL}${NL}`);
  const body = res.body.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      tail += dec.decode(chunk, { stream: true });
      const lines = tail.split(NL); tail = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (!ev || typeof ev !== 'object') continue; // `data: null` is not an event
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          toolIndex += 1;
          ctl.enqueue(sse({ tool_calls: [{ index: toolIndex, id: ev.content_block.id, type: 'function', function: { name: ev.content_block.name, arguments: '' } }] }));
        } else if (ev.type === 'content_block_delta') {
          if (ev.delta?.type === 'text_delta') { if (typeof ev.delta.text === 'string') ctl.enqueue(sse({ content: ev.delta.text })); }
          else if (ev.delta?.type === 'input_json_delta') ctl.enqueue(sse({ tool_calls: [{ index: toolIndex, function: { arguments: ev.delta.partial_json } }] }));
        } else if (ev.type === 'message_delta') ctl.enqueue(sse({}, stopOf(ev.delta?.stop_reason)));
        else if (ev.type === 'message_stop') ctl.enqueue(enc.encode(`data: [DONE]${NL}${NL}`));
      }
    },
  }));
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}
