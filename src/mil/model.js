// SPDX-License-Identifier: Apache-2.0
// Optional model engine. The endpoint is operator configuration, never a URL
// from the request. The key is sent as a header and is not written into the draft.

import { agentByKind, taskingMessage } from './agents.js';
import { parseModelDraft } from './drafts.js';
import { publicHttpsUrl, readCapped } from './guards.js';

export function chatCompletionsUrl(url) {
  const path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) return url;
  const next = new URL(url.origin);
  if (path === '' || path === '/' || path === '/v1') next.pathname = '/v1/chat/completions';
  else next.pathname = `${path}/chat/completions`;
  return next;
}

export function modelConfig(env) {
  if (!env?.MIL_MODEL_URL) return { ok: false, code: 'model_not_configured', error: 'Model engine is not configured.', status: 409 };
  const checked = publicHttpsUrl(env.MIL_MODEL_URL);
  if (!checked.ok) return { ok: false, code: 'bad_model_url', error: 'Model URL is not allowed.', status: 409 };
  const keyEnv = env.MIL_MODEL_API_KEY_ENV || 'MIL_MODEL_API_KEY';
  if (!/^[A-Z][A-Z0-9_]{0,80}$/.test(keyEnv)) {
    return { ok: false, code: 'bad_model_url', error: 'Model key env name is not allowed.', status: 409 };
  }
  const key = env[keyEnv];
  const model = typeof env.MIL_MODEL === 'string' && env.MIL_MODEL.trim() ? env.MIL_MODEL.trim().slice(0, 120) : 'staff-draft';
  return {
    ok: true,
    url: chatCompletionsUrl(checked.url).toString(),
    key: typeof key === 'string' ? key : '',
    model,
  };
}

export function modelStatus(env) {
  const cfg = modelConfig(env);
  return { configured: cfg.ok === true };
}

export async function completeStaffDraft(env, { agent, tasking, kind }, fetchImpl = globalThis.fetch) {
  const cfg = modelConfig(env);
  if (!cfg.ok) return cfg;
  let response;
  try {
    response = await fetchImpl(cfg.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        max_tokens: 2000,
        messages: [
          { role: 'system', content: agent.instructions },
          { role: 'user', content: taskingMessage(tasking, kind) },
        ],
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return { ok: false, code: 'model_unreachable', error: 'Model engine could not be reached.', status: 502 };
  }
  const text = await readCapped(response, 65536);
  if (!response.ok || text == null) {
    return { ok: false, code: 'model_refused', error: 'Model engine did not return a draft.', status: 502 };
  }
  let data;
  try { data = JSON.parse(text); } catch {
    return { ok: false, code: 'model_refused', error: 'Model engine did not return a draft.', status: 502 };
  }
  const raw = data?.choices?.[0]?.message?.content;
  // Some OpenAI-compatible engines return content as an array of {type:'text', text} parts.
  const content = Array.isArray(raw)
    ? raw.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('')
    : raw;
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, code: 'model_refused', error: 'Model engine returned an empty draft.', status: 502 };
  }
  return { ok: true, text: content };
}

export async function draftWithModel(tasking, env, fetchImpl = globalThis.fetch) {
  const products = [];
  for (const kind of tasking.products) {
    const agent = agentByKind(kind);
    if (!agent) return { ok: false, code: 'bad_tasking', error: 'Unknown product kind.', status: 400 };
    const done = await completeStaffDraft(env, { agent, tasking, kind }, fetchImpl);
    if (!done.ok) return done;
    const parsed = parseModelDraft(kind, done.text, tasking);
    if (!parsed.ok) return { ok: false, code: 'invalid_draft', error: parsed.error, status: 422 };
    products.push(parsed.product);
  }
  return { ok: true, products };
}
