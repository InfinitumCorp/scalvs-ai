// Cloudflare Workers entry for SCALVS.ai. Static files come from Workers Static
// Assets (dist/, built by scripts/build-assets.mjs); only /api/* reaches this
// script (assets.run_worker_first in wrangler.jsonc). The handlers in api/ are
// Web-standard (Request -> Response) and read config from process.env, which
// nodejs_compat fills from the Worker's vars and secrets.
import * as run from './api/run.js';
import * as forecast from './api/forecast.js';
import * as google from './api/google.js';
import * as jobs from './api/jobs.js';
import * as state from './api/state.js';
import { bindWaitUntil } from './api/_aws.js';
import * as connectors from './api/connectors.js';
import * as automations from './api/automations.js';
import { imagine, share } from './api/grok.js';
import * as scalvsAgent from './api/scalvs-agent.js';
import * as search from './api/search.js';
import * as sync from './api/sync.js';
import * as mil from './api/mil.js';

export { MilGate } from './api/mil-gate.js';

// Durable Object class: one per account, the single writer for /api/sync (api/_sync-store.js).
export { SyncRecord } from './api/_sync-store.js';
import { budgetedAI, FreeAllowanceUsed } from './api/_ai-budget.js';
import { langfuseFromEnv, tracedAI } from './api/_ai-langfuse.mjs';
import { withX402 } from './api/_x402.js';

// Every Workers AI call on the account is charged to one shared ledger (the conjure-llm
// Worker's Budget Durable Object), so usage stays inside the free 10,000 neurons a day.
const budgeted = (env, ctx) => (env.AI && env.AI_BUDGET ? { ...env, AI: budgetedAI(env.AI, env.AI_BUDGET, { waitUntil: ctx?.waitUntil?.bind(ctx) }) } : env);
// Langfuse: one span per Workers AI call (model, latency, tokens, errors; no prompts unless
// LANGFUSE_CAPTURE_CONTENT=on). On whenever LANGFUSE_PUBLIC_KEY + LANGFUSE_SECRET_KEY are set; LANGFUSE=off disables.
const withBudget = (env, ctx) => {
  const out = budgeted(env, ctx);
  const tracer = out.AI ? langfuseFromEnv(env, { product: 'scalvs' }) : null;
  return tracer ? { ...out, AI: tracedAI(out.AI, tracer, { waitUntil: ctx?.waitUntil?.bind(ctx) }) } : out;
};

const ROUTES = { '/api/run': run, '/api/forecast': forecast, '/api/jobs': jobs, '/api/state': state, '/api/imagine': { POST: imagine }, '/api/share': { GET: share, POST: share }, '/api/openclaw': scalvsAgent, '/api/search': search, '/api/sync': sync };
// Constant-time string comparison (the mirror key is a secret).
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Who a POST is rate-limited as. Requests through the Russia mirror (mirror/cloudrun) all come from
 * the mirror's address; when the mirror proves itself with the MIRROR_KEY secret, its
 * x-scalvs-client-ip header names the real visitor instead. Without MIRROR_KEY set nothing changes.
 */
export function rateLimitKey(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const claimed = request.headers.get('x-scalvs-client-ip');
  if (claimed && sameSecret(request.headers.get('x-scalvs-mirror-key'), env?.MIRROR_KEY)) {
    const visitor = claimed.trim().slice(0, 64);
    if (/^[0-9a-fA-F:.]+$/.test(visitor)) return `mirror:${visitor}`;
  }
  return ip;
}

/**
 * The limiter bucket for a rateLimitKey. One IPv6 subscriber usually holds a whole /64 and can take a
 * new address for every request, so IPv6 is counted per /64. IPv4 (also in its ::ffff: mapped form,
 * which would otherwise all share one /64) is counted per address.
 */
export function rateLimitBucket(key) {
  const prefix = key.startsWith('mirror:') ? 'mirror:' : '';
  const ip = key.slice(prefix.length);
  if (!ip.includes(':')) return key;
  let host;
  try {
    host = new URL(`http://[${ip}]`).hostname.slice(1, -1); // canonical lower-case hex form
  } catch {
    return key;
  }
  const [head, tail] = host.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const [hi, lo] = groups.slice(6).map((g) => parseInt(g, 16));
    return `${prefix}${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return `${prefix}${groups.slice(0, 4).join(':')}::/64`;
}

export const MAX_API_BODY = 16 * 1024 * 1024;

const tooLarge = () => new Response(JSON.stringify({ error: 'Request too large.' }), {
  status: 413, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json' },
});

/**
 * A chunked upload declares no content-length, so it is counted as it is read. Returns the request
 * with its body buffered, or null as soon as it passes the limit (the rest is never read).
 */
async function boundedBody(request, limit) {
  if (!request.body || request.headers.has('content-length')) return request;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new Request(request, { body: await new Blob(chunks).arrayBuffer() });
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default {
  async fetch(request, rawEnv, ctx) {
    const env = withBudget(rawEnv, ctx);
    const { pathname } = new URL(request.url);
    const isConnectors = pathname.startsWith('/api/connectors') || pathname === '/api/oauth/callback';
    const isGoogle = pathname.startsWith('/api/google');
    const isAutomations = pathname.startsWith('/api/automations');
    const isSync = pathname.replace(/\/$/, '') === '/api/sync';
    const isMil = pathname === '/api/mil' || pathname.startsWith('/api/mil/');
    const api = isGoogle ? { [request.method]: google.handle }
      : isConnectors ? { [request.method]: connectors.handle }
      : isAutomations ? { [request.method]: automations.handle }
      : isMil ? { [request.method]: mil.handle }
      : ROUTES[pathname.replace(/\/$/, '')];
    if (!api) return env.ASSETS.fetch(request);
    // Own handlers only: a custom method such as "constructor" must not reach an inherited
    // Object.prototype function (Object(request) would echo the request and its headers back).
    const handler = Object.hasOwn(api, request.method) && typeof api[request.method] === 'function' ? api[request.method] : null;
    if (!handler) return new Response('Method Not Allowed', { status: 405, headers: SECURITY_HEADERS });
    // No API takes more than ~13 MB (a share with images); a larger declared body is refused before
    // any handler parses it, so one request can't fill the isolate's memory.
    if (Number(request.headers.get('content-length')) > MAX_API_BODY) return tooLarge();
    // Model calls cost money and the API is public: cap POSTs per client IP.
    if (request.method === 'POST' && env.API_LIMIT) {
      const { success } = await env.API_LIMIT.limit({ key: rateLimitBucket(rateLimitKey(request, env)) });
      if (!success) {
        return new Response(JSON.stringify({ error: 'Too many requests. Wait a minute and retry.' }), {
          status: 429, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json', 'retry-after': '60' },
        });
      }
    }
    const bounded = await boundedBody(request, MAX_API_BODY);
    if (!bounded) return tooLarge();
    const call = async () => {
      try {
        return await handler(bounded, env, ctx);
      } catch (err) {
        if (err instanceof FreeAllowanceUsed) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 429, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json' },
          });
        }
        // Anything else: a JSON 500 with the usual headers instead of the platform's error page.
        // Only the message is logged (never the request), and nothing internal goes to the caller.
        console.error('api error', pathname, String(err?.message || err).slice(0, 300));
        return new Response(JSON.stringify({ error: 'Something went wrong. Please try again.' }), {
          status: 500, headers: { ...SECURITY_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' },
        });
      }
    };
    // x402: AI agents and scripts pay per request (default $0.001 USDC on Base); people on
    // scalvs.app stay free. Inert until X402_PAY_TO is set; X402=off disables. Connectors,
    // OAuth, automations and sync are signed-in site features and are never gated.
    // MIL staff drafts are not a paid public API. x402 stays on the commercial routes.
    const response = isConnectors || isGoogle || isAutomations || isSync || isMil ? await call() : await withX402(bounded, env, call);
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    // redirects (OAuth) keep their Location; Response.redirect headers are immutable, so copy
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  // Cron (wrangler.jsonc triggers.crons): run due automations.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(automations.runDue(withBudget(env, ctx)));
  },
};
