// SPDX-License-Identifier: Apache-2.0
// HTTP surface for the MIL edition. Drafting is open once the edition is
// enabled. Deciding, reading the audit and releasing a package to ODIN require
// the duty token. An ODIN ingest requires its own token. Neither token is
// logged. Approval does not execute a plan.

import { AGENTS } from '../src/mil/agents.js';
import { draftProducts, refusalProduct } from '../src/mil/drafts.js';
import {
  BANNER, CLASSIFICATION, EDITION_ID, EDITION_NAME, LICENSE, SCHEMA,
} from '../src/mil/edition.js';
import { bearer, configuredSecret, sameSecret } from '../src/mil/guards.js';
import { draftWithModel, modelStatus } from '../src/mil/model.js';
import { odinStatus, parseInbound, submitToOdin } from '../src/mil/odin.js';
import { emptyState, reduce } from '../src/mil/service.js';
import { assessTasking, parseTasking } from '../src/mil/tasking.js';

const MAX_BODY = 64 * 1024;
const PRODUCT = /^\/api\/mil\/products\/(mil_[a-f0-9]{16})(?:\/(submit|revise|decide))?$/;

let memory = emptyState();

export function resetMilForTests() {
  memory = emptyState();
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function reply(out) {
  if (out.error) return json({ error: out.error.error, code: out.error.code }, out.status);
  return json(out.result, out.status);
}

function route(method, pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/api/mil') return method === 'GET' ? { name: 'status' } : { name: 'method' };
  if (path === '/api/mil/products') return method === 'GET' ? { name: 'list' } : { name: 'method' };
  if (path === '/api/mil/audit') return method === 'GET' ? { name: 'audit' } : { name: 'method' };
  if (path === '/api/mil/drafts') return method === 'POST' ? { name: 'drafts' } : { name: 'method' };
  if (path === '/api/mil/odin/submit') return method === 'POST' ? { name: 'odin-submit' } : { name: 'method' };
  if (path === '/api/mil/odin/ingest') return method === 'POST' ? { name: 'odin-ingest' } : { name: 'method' };
  const match = PRODUCT.exec(path);
  if (!match) return null;
  if (!match[2]) return method === 'GET' ? { name: 'get', productId: match[1] } : { name: 'method' };
  if (method !== 'POST') return { name: 'method' };
  return { name: match[2], productId: match[1] };
}

async function commit(env, action) {
  const namespace = env?.MIL_GATE;
  if (namespace?.idFromName && namespace?.get) {
    const stub = namespace.get(namespace.idFromName('scalvs-mil'));
    const response = await stub.fetch('https://mil-gate.internal/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(action),
    });
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== 'object') return { result: undefined, error: { error: 'The MIL gate returned an unreadable reply.', code: 'gate' }, status: 502 };
    return { result: data.result, error: data.error, status: data.status || response.status };
  }
  const out = reduce(memory, action);
  if (out.write) memory = out.state;
  return { result: out.result, error: out.error, status: out.status };
}

function duty(request, env, tokenName) {
  const expected = configuredSecret(env?.[tokenName]);
  if (!expected) {
    const error = tokenName === 'ODIN_INGEST_TOKEN'
      ? 'ODIN ingest is not configured.'
      : 'Commander approval is not configured.';
    return { ok: false, status: 503, error, code: 'gate_unconfigured' };
  }
  const got = bearer(request);
  if (!got || !sameSecret(got, expected)) {
    return { ok: false, status: 401, error: 'Unauthorized.', code: 'unauthorized' };
  }
  return { ok: true };
}

function statusBody(env, count) {
  return {
    edition: EDITION_ID,
    name: EDITION_NAME,
    schema: SCHEMA,
    license: LICENSE,
    classification: CLASSIFICATION,
    banner: BANNER,
    enabled: true,
    agents: AGENTS.map(({ id, kind, name }) => ({ id, kind, name })),
    approval: configuredSecret(env?.MIL_COMMANDER_TOKEN) ? 'token' : 'unconfigured',
    ingest: configuredSecret(env?.ODIN_INGEST_TOKEN) ? 'token' : 'unconfigured',
    odin: odinStatus(env),
    model: modelStatus(env),
    persistence: env?.MIL_GATE?.idFromName ? 'durable' : 'memory',
    exchange: 'excluded',
    products: count,
    notice: 'Outputs are drafts for commander approval. They are not orders.',
  };
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    return { ok: false, response: json({ error: 'Request too large.', code: 'too_large' }, 413) };
  }
  const text = await request.text();
  if (text.length > MAX_BODY) return { ok: false, response: json({ error: 'Request too large.', code: 'too_large' }, 413) };
  if (!text) return { ok: true, body: {} };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, response: json({ error: 'Body must be a JSON object.', code: 'bad_json' }, 400) };
    }
    return { ok: true, body };
  } catch {
    return { ok: false, response: json({ error: 'Body must be JSON.', code: 'bad_json' }, 400) };
  }
}

async function createDrafts(body, env, taskingSource = 'local') {
  const parsed = parseTasking(body, {
    source: taskingSource,
    id: taskingSource === 'odin' ? body.id : undefined,
    odinRef: taskingSource === 'odin' ? body.odinRef : undefined,
  });
  if (!parsed.ok) return json({ error: parsed.error, code: parsed.code }, 400);
  const assessment = assessTasking(parsed.tasking);
  if (!assessment.ok) {
    const refusal = refusalProduct(assessment, parsed.tasking);
    if (!refusal.ok) return json({ error: refusal.error, code: 'invalid_draft' }, 422);
    const out = await commit(env, { op: 'add', product: refusal.product });
    if (out.error) return reply(out);
    return json({ refused: true, codes: assessment.codes, reason: assessment.reason, product: out.result }, 422);
  }
  let built;
  if (body.engine === 'model') built = await draftWithModel(parsed.tasking, env);
  else if (body.engine && body.engine !== 'template') return json({ error: 'Unknown engine.', code: 'bad_engine' }, 400);
  else built = draftProducts(parsed.tasking);
  if (!built.ok) return json({ error: built.error, code: built.code || 'invalid_draft' }, built.status || 422);
  return reply(await commit(env, { op: 'add-many', products: built.products }));
}

async function release(body, env) {
  const ids = Array.isArray(body.productIds) ? body.productIds.slice(0, 10) : [];
  if (!ids.length) return json({ error: 'No products.', code: 'empty' }, 400);
  const products = [];
  for (const productId of ids) {
    const out = await commit(env, { op: 'get', productId });
    if (out.error) return reply(out);
    if (out.result.status !== 'pending' && out.result.status !== 'approved') {
      return json({ error: 'Submit the draft before releasing it.', code: 'conflict' }, 409);
    }
    products.push(out.result);
  }
  const fresh = products.filter((product) => !product.odinRef);
  if (!fresh.length) return json({ already: true, products, keptLocal: true });
  const sent = await submitToOdin(fresh, env);
  if (!sent.ok) return json({ error: sent.error, code: sent.code, keptLocal: true }, sent.code === 'odin_unconfigured' ? 409 : 502);
  const marked = await commit(env, { op: 'mark-odin', productIds: fresh.map((product) => product.id), odinRef: sent.odinRef });
  if (marked.error) {
    return json({
      error: 'ODIN accepted the package but the local record could not be marked. Reconcile before sending again.',
      code: marked.error.code,
      odinRef: sent.odinRef,
      keptLocal: false,
    }, 409);
  }
  return json({ already: false, keptLocal: false, odinRef: sent.odinRef, products: marked.result.products });
}

export async function handle(request, env) {
  const source = env == null ? process.env : env;
  const url = new URL(request.url);
  const routed = route(request.method, url.pathname);
  if (!routed) return json({ error: 'Not found.', code: 'not_found' }, 404);
  if (routed.name === 'method') return json({ error: 'Method not allowed.', code: 'method' }, 405);
  if (source.MIL_ENABLED !== '1') {
    if (routed.name === 'status') {
      return json({
        edition: EDITION_ID,
        name: EDITION_NAME,
        enabled: false,
        banner: BANNER,
        notice: 'Set MIL_ENABLED=1 to turn on the MIL edition. Outputs are drafts for commander approval.',
      });
    }
    return json({ error: 'The MIL edition is not enabled.', code: 'disabled' }, 409);
  }
  if (routed.name === 'status') {
    const listed = await commit(source, { op: 'list' });
    return json(statusBody(source, listed.result?.products?.length || 0));
  }
  if (routed.name === 'audit') {
    const auth = duty(request, source, 'MIL_COMMANDER_TOKEN');
    if (!auth.ok) return json({ error: auth.error, code: auth.code }, auth.status);
    return reply(await commit(source, { op: 'audit' }));
  }
  if (routed.name === 'list') return reply(await commit(source, { op: 'list' }));
  if (routed.name === 'get') return reply(await commit(source, { op: 'get', productId: routed.productId }));
  if (request.method !== 'POST') return json({ error: 'Method not allowed.', code: 'method' }, 405);

  const body = await readJson(request);
  if (!body.ok) return body.response;

  if (routed.name === 'drafts') return createDrafts(body.body, source);
  if (routed.name === 'submit') return reply(await commit(source, { op: 'submit', productId: routed.productId }));
  if (routed.name === 'revise') {
    const current = await commit(source, { op: 'get', productId: routed.productId });
    if (current.error) return reply(current);
    if (current.result.status !== 'returned') return json({ error: 'Only a returned draft can be revised.', code: 'conflict' }, 409);
    const tasking = current.result.tasking || {};
    const parsed = parseTasking({
      mission: body.body.mission ?? tasking.mission,
      situation: body.body.situation ?? tasking.situation,
      constraints: body.body.constraints ?? tasking.constraints,
      commanderIntent: body.body.commanderIntent ?? tasking.commanderIntent,
      products: [current.result.kind],
    }, { source: tasking.source, id: tasking.id, odinRef: tasking.odinRef });
    if (!parsed.ok) return json({ error: parsed.error, code: parsed.code }, 400);
    const assessment = assessTasking(parsed.tasking);
    if (!assessment.ok) return json({ error: assessment.reason, code: 'refused', codes: assessment.codes }, 422);
    const engine = body.body.engine || current.result.engine;
    let built;
    if (engine === 'model') built = await draftWithModel(parsed.tasking, source);
    else built = draftProducts(parsed.tasking);
    if (!built.ok) return json({ error: built.error, code: built.code || 'invalid_draft' }, built.status || 422);
    const product = built.products.find((item) => item.kind === current.result.kind) || built.products[0];
    return reply(await commit(source, { op: 'revise', productId: routed.productId, product }));
  }
  if (routed.name === 'decide') {
    const auth = duty(request, source, 'MIL_COMMANDER_TOKEN');
    if (!auth.ok) return json({ error: auth.error, code: auth.code }, auth.status);
    return reply(await commit(source, {
      op: 'decide',
      productId: routed.productId,
      commander: body.body.commander,
      decision: body.body.decision,
      comment: body.body.comment,
    }));
  }
  if (routed.name === 'odin-submit') {
    const auth = duty(request, source, 'MIL_COMMANDER_TOKEN');
    if (!auth.ok) return json({ error: auth.error, code: auth.code }, auth.status);
    return release(body.body, source);
  }
  if (routed.name === 'odin-ingest') {
    const auth = duty(request, source, 'ODIN_INGEST_TOKEN');
    if (!auth.ok) return json({ error: auth.error, code: auth.code }, auth.status);
    const inbound = parseInbound(body.body);
    if (!inbound.ok) return json({ error: inbound.error, code: inbound.code }, 400);
    if (inbound.kind === 'tasking') return createDrafts({ ...inbound.tasking, engine: 'template' }, source, 'odin');
    return reply(await commit(source, {
      op: 'decide',
      productId: inbound.productId,
      commander: inbound.commander,
      decision: inbound.decision,
      comment: inbound.comment,
    }));
  }
  return json({ error: 'Not found.', code: 'not_found' }, 404);
}

export const GET = handle;
export const POST = handle;
