// SPDX-License-Identifier: Apache-2.0
// Commander gate. Products start as drafts. A commander decision is the only
// way out of "pending", the producing agent cannot decide, and approval does
// not execute anything. The same rules apply to a decision that arrived from ODIN.

import { MAX_AUDIT, MAX_PRODUCTS } from './edition.js';
import { cleanText } from './guards.js';
import { finalizeProduct } from './drafts.js';

export function emptyState() {
  return { products: [], audit: [] };
}

function at(action) {
  if (typeof action?.now === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(action.now)) return action.now;
  return new Date().toISOString();
}

function fail(state, status, code, error) {
  return { state, result: null, error: { code, error }, status, write: false };
}

function ok(state, result, status = 200, write = false) {
  return { state, result, error: null, status, write };
}

function find(state, id) {
  if (typeof id !== 'string') return null;
  return state.products.find((product) => product.id === id) || null;
}

function withAudit(state, entry) {
  return { ...state, audit: [...state.audit, entry].slice(-MAX_AUDIT) };
}

function replace(state, product) {
  return { ...state, products: state.products.map((item) => (item.id === product.id ? product : item)) };
}

export function parseCommander(commander) {
  if (!commander || typeof commander !== 'object') {
    return { ok: false, status: 400, code: 'commander', error: 'A commander identity is required.' };
  }
  const id = typeof commander.id === 'string' ? commander.id.trim() : '';
  const name = cleanText(commander.name, 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || id.startsWith('scalvs-mil') || id === 'staff') {
    return { ok: false, status: 403, code: 'self_approval', error: 'That id cannot record a commander decision.' };
  }
  if (commander.role !== 'commander') {
    return { ok: false, status: 403, code: 'role', error: 'Only a commander can decide.' };
  }
  if (!name) return { ok: false, status: 400, code: 'commander', error: 'Commander name is required.' };
  return { ok: true, commander: { id, name, role: 'commander' } };
}

function storeProduct(state, product, now, action) {
  if (state.products.length >= MAX_PRODUCTS) return fail(state, 409, 'full', 'The draft store is full.');
  if (state.products.some((item) => item.id === product.id)) return fail(state, 409, 'conflict', 'Draft id already exists.');
  const next = withAudit(
    { ...state, products: [...state.products, product] },
    { at: now, action, productId: product.id, actor: product.agentId, decision: null, comment: null },
  );
  return ok(next, product, 201, true);
}

export function reduce(input, action) {
  if (input == null) input = emptyState();
  if (!input || typeof input !== 'object' || !Array.isArray(input.products) || !Array.isArray(input.audit)) {
    return { state: input, result: null, error: { code: 'corrupt', error: 'Draft store cannot be read.' }, status: 500, write: false };
  }
  const now = at(action);
  const op = action?.op;
  if (op === 'list') return ok(input, { products: input.products.slice() });
  if (op === 'audit') return ok(input, { audit: input.audit.slice() });
  if (op === 'get') {
    const product = find(input, action.productId);
    if (!product) return fail(input, 404, 'not_found', 'Unknown product.');
    return ok(input, product);
  }
  if (op === 'add') {
    const finalized = finalizeProduct(action.product, now);
    if (!finalized.ok) return fail(input, 422, 'invalid_draft', finalized.error);
    const actionName = finalized.product.kind === 'refusal' ? 'refused' : 'drafted';
    return storeProduct(input, finalized.product, now, actionName);
  }
  if (op === 'add-many') {
    const products = Array.isArray(action.products) ? action.products : [];
    if (!products.length) return fail(input, 400, 'empty', 'No products.');
    if (input.products.length + products.length > MAX_PRODUCTS) return fail(input, 409, 'full', 'The draft store is full.');
    const finalized = [];
    for (const product of products) {
      const one = finalizeProduct(product, now);
      if (!one.ok) return fail(input, 422, 'invalid_draft', one.error);
      finalized.push(one.product);
    }
    let state = input;
    for (const product of finalized) {
      const stored = storeProduct(state, product, now, 'drafted');
      if (stored.error) return stored;
      state = stored.state;
    }
    return ok(state, { products: finalized }, 201, true);
  }
  if (op === 'submit') {
    const product = find(input, action.productId);
    if (!product) return fail(input, 404, 'not_found', 'Unknown product.');
    if (product.kind === 'refusal' || product.status === 'refused') {
      return fail(input, 409, 'conflict', 'A refusal cannot be submitted.');
    }
    if (product.status !== 'draft') return fail(input, 409, 'conflict', 'Only a draft can be submitted.');
    const next = { ...product, status: 'pending', updatedAt: now };
    const state = withAudit(replace(input, next), {
      at: now, action: 'submitted', productId: product.id, actor: 'staff', decision: null, comment: null,
    });
    return ok(state, next, 200, true);
  }
  if (op === 'revise') {
    const product = find(input, action.productId);
    if (!product) return fail(input, 404, 'not_found', 'Unknown product.');
    if (product.status !== 'returned') return fail(input, 409, 'conflict', 'Only a returned draft can be revised.');
    const fresh = finalizeProduct({ ...action.product, kind: product.kind, id: product.id }, now);
    if (!fresh.ok) return fail(input, 422, 'invalid_draft', fresh.error);
    const next = {
      ...fresh.product,
      id: product.id,
      revision: product.revision + 1,
      status: 'draft',
      createdAt: product.createdAt,
      updatedAt: now,
      odinRef: null,
      commanderNote: null,
      decidedBy: null,
      decidedAt: null,
      history: [...product.history, {
        revision: product.revision,
        title: product.title,
        sections: product.sections,
        courses: product.courses,
        engine: product.engine,
        at: product.updatedAt,
      }].slice(-20),
    };
    const state = withAudit(replace(input, next), {
      at: now, action: 'revised', productId: product.id, actor: product.agentId, decision: null, comment: null,
    });
    return ok(state, next, 200, true);
  }
  if (op === 'decide') {
    const product = find(input, action.productId);
    if (!product) return fail(input, 404, 'not_found', 'Unknown product.');
    if (product.kind === 'refusal' || product.status === 'refused') {
      return fail(input, 409, 'conflict', 'A refusal cannot be decided.');
    }
    if (product.status === 'approved' || product.status === 'rejected' || product.status === 'returned') {
      return fail(input, 409, 'conflict', 'This draft already has a commander decision.');
    }
    if (product.status !== 'pending') return fail(input, 409, 'conflict', 'Submit the draft before a commander decides.');
    const commander = parseCommander(action.commander);
    if (!commander.ok) return fail(input, commander.status, commander.code, commander.error);
    if (commander.commander.id === product.agentId) {
      return fail(input, 403, 'self_approval', 'The producing agent cannot approve its own draft.');
    }
    if (!['approved', 'returned', 'rejected'].includes(action.decision)) {
      return fail(input, 400, 'decision', 'Decision must be approved, returned or rejected.');
    }
    const comment = cleanText(action.comment, 2000);
    if ((action.decision === 'returned' || action.decision === 'rejected') && comment.length < 4) {
      return fail(input, 400, 'comment', 'Return and reject need a comment.');
    }
    const next = {
      ...product,
      status: action.decision,
      updatedAt: now,
      commanderNote: comment || null,
      decidedBy: commander.commander,
      decidedAt: now,
    };
    const state = withAudit(replace(input, next), {
      at: now,
      action: 'decided',
      productId: product.id,
      actor: commander.commander.id,
      decision: action.decision,
      comment: comment || null,
    });
    return ok(state, next, 200, true);
  }
  if (op === 'mark-odin') {
    const ids = Array.isArray(action.productIds) ? action.productIds : [];
    if (!ids.length) return fail(input, 400, 'empty', 'No products.');
    const odinRef = typeof action.odinRef === 'string' ? action.odinRef.trim() : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/.test(odinRef)) {
      return fail(input, 400, 'odin_receipt', 'ODIN receipt had no usable id.');
    }
    const found = [];
    for (const id of ids) {
      const product = find(input, id);
      if (!product) return fail(input, 404, 'not_found', 'Unknown product.');
      if (product.status !== 'pending' && product.status !== 'approved') {
        return fail(input, 409, 'conflict', 'Submit the draft before releasing it.');
      }
      found.push(product);
    }
    let state = input;
    const products = [];
    for (const product of found) {
      if (product.odinRef) {
        products.push(product);
        continue;
      }
      const next = { ...product, odinRef, updatedAt: now };
      state = withAudit(replace(state, next), {
        at: now, action: 'released_to_odin', productId: product.id, actor: 'commander', decision: null, comment: null,
      });
      products.push(next);
    }
    return ok(state, { products, odinRef }, 200, state !== input);
  }
  return fail(input, 400, 'bad_op', 'Unknown operation.');
}
