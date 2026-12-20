// SPDX-License-Identifier: Apache-2.0
// ODIN° integration. Outbound packages are staff drafts. Inbound packets are
// tasking or a commander decision. The transport is not itself an approval:
// a decision still has to pass the commander gate. Tokens are not copied
// into the package.

import { BANNER, CLASSIFICATION, EDITION_ID, SCHEMA } from './edition.js';
import { configuredSecret, publicHttpsUrl, readCapped } from './guards.js';
import { parseTasking } from './tasking.js';

export function odinConfig(env) {
  if (!env?.ODIN_URL) return { ok: false };
  const checked = publicHttpsUrl(env.ODIN_URL);
  if (!checked.ok) return { ok: false, rejected: true };
  return {
    ok: true,
    host: checked.url.host,
    submitUrl: new URL('/v1/staff-drafts', checked.url.origin).toString(),
  };
}

/** Safe to return to the browser: host only, never the token or the path. */
export function odinStatus(env) {
  if (!env?.ODIN_URL) return { configured: false, host: null, tokenSet: false };
  const cfg = odinConfig(env);
  if (!cfg.ok) return { configured: false, host: null, tokenSet: false, urlAccepted: false };
  const tokenSet = Boolean(configuredSecret(env.ODIN_TOKEN));
  return { configured: tokenSet, host: cfg.host, tokenSet, urlAccepted: true };
}

function publicTasking(tasking) {
  if (!tasking) return null;
  return {
    id: tasking.id,
    mission: tasking.mission,
    situation: tasking.situation,
    constraints: tasking.constraints,
    commanderIntent: tasking.commanderIntent,
    products: tasking.products,
    source: tasking.source,
    odinRef: tasking.odinRef,
  };
}

function publicProduct(product) {
  return {
    id: product.id,
    kind: product.kind,
    revision: product.revision,
    status: product.status,
    banner: product.banner,
    classification: product.classification,
    title: product.title,
    engine: product.engine,
    agentId: product.agentId,
    sections: product.sections,
    courses: product.courses,
    tasking: publicTasking(product.tasking),
    decidedBy: product.decidedBy,
    decidedAt: product.decidedAt,
    commanderNote: product.commanderNote,
  };
}

export function packageForOdin(products) {
  return {
    schema: SCHEMA,
    edition: EDITION_ID,
    kind: 'staff-draft',
    classification: CLASSIFICATION,
    disclaimer: `${BANNER} Not for execution.`,
    products: products.map(publicProduct),
  };
}

export async function submitToOdin(products, env, fetchImpl = globalThis.fetch) {
  const cfg = odinConfig(env);
  const token = configuredSecret(env?.ODIN_TOKEN);
  if (!cfg.ok || !token) {
    return { ok: false, keptLocal: true, code: 'odin_unconfigured', error: 'ODIN is not configured. The draft stays local.' };
  }
  const pkg = packageForOdin(products);
  let response;
  try {
    response = await fetchImpl(cfg.submitUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(pkg),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, keptLocal: true, code: 'odin_unreachable', error: 'ODIN could not be reached. The draft stays local.' };
  }
  const text = await readCapped(response, 65536);
  if (!response.ok || text == null) {
    return {
      ok: false,
      keptLocal: true,
      code: 'odin_refused',
      error: `ODIN refused the package (HTTP ${response.status}). The draft stays local.`,
    };
  }
  let data;
  try { data = JSON.parse(text); } catch {
    return { ok: false, keptLocal: true, code: 'odin_receipt', error: 'ODIN returned an unreadable receipt. The draft stays local.' };
  }
  const odinRef = typeof data?.id === 'string' ? data.id.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/.test(odinRef)) {
    return { ok: false, keptLocal: true, code: 'odin_receipt', error: 'ODIN receipt had no usable id. The draft stays local.' };
  }
  return { ok: true, keptLocal: false, odinRef };
}

export function parseInbound(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'bad_packet', error: 'ODIN packet must be a JSON object.' };
  }
  if (body.schema !== SCHEMA) return { ok: false, code: 'bad_schema', error: 'Unsupported ODIN schema.' };
  if (body.kind === 'tasking') {
    const parsed = parseTasking(body, { source: 'odin' });
    if (!parsed.ok) return parsed;
    return { ok: true, kind: 'tasking', tasking: parsed.tasking };
  }
  if (body.kind === 'decision') {
    return {
      ok: true,
      kind: 'decision',
      productId: body.productId,
      commander: body.commander,
      decision: body.decision,
      comment: body.comment,
    };
  }
  return { ok: false, code: 'bad_packet', error: 'Unsupported ODIN packet.' };
}
