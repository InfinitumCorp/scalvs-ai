// Minimal MCP client over Streamable HTTP (spec 2025-06-18), enough for connectors:
// initialize -> notifications/initialized -> tools/list | tools/call.
// Each operation opens a fresh MCP session, so it fits short Worker requests.
// Replies may be plain JSON or an SSE stream; both are handled.

const PROTOCOL = '2025-06-18';
import { readUpTo } from './_vault.js';

const TIMEOUT_MS = 25000;
// Largest single answer read from a connector (one SSE event, or a plain JSON reply).
const MAX_ANSWER = 4 * 1024 * 1024;

export class AuthRequired extends Error {
  constructor(wwwAuthenticate) { super('Sign-in required'); this.wwwAuthenticate = wwwAuthenticate || ''; }
}

async function readSseFor(res, id) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const answer = (event) => {
    const data = event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (!data) return null;
    let msg;
    try { msg = JSON.parse(data); } catch { return null; }
    return msg?.id === id && ('result' in msg || 'error' in msg) ? msg : null;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Normalize after joining, so a CRLF split across two network chunks still counts.
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const msg = answer(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 2);
        if (msg) return msg;
      }
      if (buffer.length > MAX_ANSWER) throw new Error('The connector sent an oversized event');
    }
    // A server that ends the stream right after its last event, without the blank line.
    const msg = answer((buffer + decoder.decode()).replace(/\r\n?/g, '\n').trim());
    if (msg) return msg;
  } finally { reader.cancel().catch(() => {}); }
  throw new Error('The connector closed the stream without answering');
}

export function mcpSession(url, headers = {}, { fetchImpl = fetch } = {}) {
  let sessionId = null;
  let negotiated = null;
  let nextId = 1;

  async function post(message) {
    const h = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    };
    if (sessionId) h['mcp-session-id'] = sessionId;
    if (negotiated) h['mcp-protocol-version'] = negotiated;
    // The connector URL passed checkUrl (public https only); a redirect could point anywhere,
    // including private addresses, so only same-origin redirects are followed.
    let res;
    let target = url;
    for (let hop = 0; ; hop++) {
      res = await fetchImpl(target, { method: 'POST', headers: h, body: JSON.stringify(message), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) break;
      res.body?.cancel().catch(() => {});
      let next;
      try { next = new URL(location, target); } catch { next = null; }
      if (!next || next.origin !== new URL(url).origin || hop >= 3) throw new Error('The connector redirected to another server; enter its final URL instead');
      target = next.href;
    }
    if (res.status === 401 || res.status === 403) {
      const www = res.headers.get('www-authenticate');
      res.body?.cancel().catch(() => {});
      // 403 without credentials also means "sign in" (GitHub answers that way)
      if (res.status === 401 || !h.authorization || /invalid_token|insufficient_scope/.test(www || '')) throw new AuthRequired(www);
    }
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    return res;
  }

  async function request(method, params) {
    const id = nextId++;
    const res = await post({ jsonrpc: '2.0', id, method, params });
    if (!res.ok) {
      const text = await readUpTo(res, 1024).catch(() => '');
      throw new Error(`Connector answered ${res.status}${text ? `: ${text.slice(0, 160)}` : ''}`);
    }
    const type = res.headers.get('content-type') || '';
    let msg;
    if (type.includes('text/event-stream')) msg = await readSseFor(res, id);
    else {
      const text = await readUpTo(res, MAX_ANSWER + 1);
      if (text.length > MAX_ANSWER) throw new Error('The connector sent an oversized answer');
      try { msg = JSON.parse(text); } catch { throw new Error('The connector answered with something that is not JSON'); }
      if (!msg || typeof msg !== 'object') throw new Error('The connector answered with something that is not JSON');
      // The answer to this request: a batch array holds it among others, and a reply to another
      // request (another id) is not it. An error with no id (a parse error) still counts.
      const ours = (m) => m && typeof m === 'object' && (m.id === id || (m.error && m.id == null));
      msg = Array.isArray(msg) ? msg.find(ours) : ours(msg) || !('id' in msg) ? msg : null;
      if (!msg) throw new Error('The connector answered a different request');
    }
    if (msg.error) throw new Error(`Connector error: ${msg.error.message || JSON.stringify(msg.error).slice(0, 160)}`);
    return msg.result;
  }

  async function notify(method, params) {
    const res = await post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    res.body?.cancel().catch(() => {});
  }

  return {
    async initialize() {
      const result = await request('initialize', {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'SCALVS.ai', version: '1.0.0' },
      });
      negotiated = result?.protocolVersion || PROTOCOL;
      await notify('notifications/initialized');
      return result;
    },
    request,
  };
}

export async function listTools(url, headers, opts) {
  const s = mcpSession(url, headers, opts);
  await s.initialize();
  const tools = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const r = await s.request('tools/list', cursor ? { cursor } : {});
    // A malformed entry (null, no name) is skipped rather than failing the whole list.
    if (Array.isArray(r?.tools)) tools.push(...r.tools.filter((t) => t && typeof t === 'object' && typeof t.name === 'string' && t.name));
    cursor = r?.nextCursor;
    if (!cursor) break;
  }
  return tools.map((t) => ({
    name: String(t.name),
    description: String(t.description || '').slice(0, 1000),
    inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    annotations: t.annotations && typeof t.annotations === 'object' ? t.annotations : {},
  }));
}

export async function callTool(url, headers, name, args, opts) {
  const s = mcpSession(url, headers, opts);
  await s.initialize();
  const r = await s.request('tools/call', { name, arguments: args || {} });
  return { text: toolText(r), isError: Boolean(r?.isError) };
}

// Text of a tools/call result: text blocks, structured content, resource text; images noted.
export function toolText(result) {
  const parts = [];
  // A malformed block (null, a string, text that isn't a string) is skipped, not allowed to throw
  // away the whole result.
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') { if (typeof block.text === 'string') parts.push(block.text); }
    else if (block.type === 'resource' && typeof block.resource?.text === 'string') parts.push(block.resource.text);
    else if (block.type === 'resource_link') parts.push(`[${block.name || 'resource'}] ${block.uri}`);
    else if (block.type === 'image') parts.push('[image]');
  }
  if (!parts.length && result?.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  return parts.join('\n').trim();
}
