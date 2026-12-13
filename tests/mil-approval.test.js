// Commander gate: draft, submit, decide, return, revise. Approval does not execute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MilGate } from '../api/mil-gate.js';
import { draftProduct } from '../src/mil/drafts.js';
import { MAX_PRODUCTS } from '../src/mil/edition.js';
import { emptyState, reduce } from '../src/mil/service.js';
import { parseTasking } from '../src/mil/tasking.js';

const NOW = '2026-12-13T06:00:00.000Z';
const LATER = '2026-12-13T07:00:00.000Z';
const commander = { id: 'cdr.1', name: 'Commander One', role: 'commander' };
const mission = 'Defend the harbor with the forces already named.';

function tasking(text = mission) {
  return parseTasking({ mission: text, constraints: 'Sustainment is limited.' }).tasking;
}

function drafted(text) {
  const draft = draftProduct('coa', tasking(text), NOW);
  if (!draft.ok) throw new Error(draft.error);
  return reduce(emptyState(), { op: 'add', product: draft.product, now: NOW });
}

test('a new product is a draft, and the caller cannot stamp it approved', () => {
  const added = drafted();
  assert.equal(added.status, 201);
  assert.equal(added.result.status, 'draft');
  assert.equal(added.write, true);
  const forged = draftProduct('coa', tasking()).product;
  forged.status = 'approved';
  const out = reduce(emptyState(), { op: 'add', product: forged, now: NOW });
  assert.equal(out.result.status, 'draft');
});

test('approval requires submit, a commander, and a product that is pending', () => {
  const added = drafted();
  const id = added.result.id;
  const early = reduce(added.state, { op: 'decide', productId: id, commander, decision: 'approved', now: LATER });
  assert.equal(early.status, 409);
  const pending = reduce(added.state, { op: 'submit', productId: id, now: LATER });
  assert.equal(pending.result.status, 'pending');
  const approved = reduce(pending.state, { op: 'decide', productId: id, commander, decision: 'approved', comment: 'Noted.', now: LATER });
  assert.equal(approved.status, 200);
  assert.equal(approved.result.status, 'approved');
  assert.equal(approved.result.decidedBy.id, 'cdr.1');
  assert.equal(approved.result.commanderNote, 'Noted.');
  const again = reduce(approved.state, { op: 'decide', productId: id, commander, decision: 'rejected', comment: 'Changed my mind.', now: LATER });
  assert.equal(again.status, 409);
  assert.match(again.error.error, /already has a commander decision/);
  assert.equal(again.write, false);
  assert.equal(again.state.products[0].status, 'approved');
  const revised = reduce(approved.state, { op: 'revise', productId: id, product: draftProduct('coa', tasking()).product, now: LATER });
  assert.equal(revised.status, 409);
});

test('the producing agent and a non-commander cannot decide', () => {
  const added = drafted();
  const submitted = reduce(added.state, { op: 'submit', productId: added.result.id, now: NOW });
  const agent = reduce(submitted.state, {
    op: 'decide', productId: added.result.id, decision: 'approved', now: LATER,
    commander: { id: 'scalvs-mil-coa', name: 'Agent', role: 'commander' },
  });
  assert.equal(agent.status, 403);
  assert.equal(agent.error.code, 'self_approval');
  const analyst = reduce(submitted.state, {
    op: 'decide', productId: added.result.id, decision: 'approved', now: LATER,
    commander: { id: 'analyst.1', name: 'Analyst', role: 'analyst' },
  });
  assert.equal(analyst.status, 403);
  assert.equal(analyst.error.code, 'role');
  assert.equal(submitted.result.status, 'pending');
  assert.equal(agent.write, false);
  assert.equal(analyst.write, false);
});

test('return needs a comment, and a revision becomes a new draft', () => {
  const added = drafted();
  const id = added.result.id;
  const pending = reduce(added.state, { op: 'submit', productId: id, now: NOW });
  const bare = reduce(pending.state, { op: 'decide', productId: id, commander, decision: 'returned', comment: 'no', now: LATER });
  assert.equal(bare.status, 400);
  const returned = reduce(pending.state, {
    op: 'decide', productId: id, commander, decision: 'returned', comment: 'Name the sustainment gap.', now: LATER,
  });
  assert.equal(returned.result.status, 'returned');
  assert.match(returned.result.commanderNote, /sustainment gap/);
  const next = draftProduct('coa', tasking('Withdraw the detachment if the commander so orders.'), LATER);
  const revised = reduce(returned.state, { op: 'revise', productId: id, product: next.product, now: LATER });
  assert.equal(revised.status, 200);
  assert.equal(revised.result.status, 'draft');
  assert.equal(revised.result.revision, 2);
  assert.equal(revised.result.history.length, 1);
  assert.equal(revised.result.commanderNote, null);
  assert.match(revised.result.tasking.mission, /Withdraw/);
  assert.match(JSON.stringify(revised.result.history[0].sections), /Defend the harbor/);
  const rejected = reduce(
    reduce(revised.state, { op: 'submit', productId: id, now: LATER }).state,
    { op: 'decide', productId: id, commander, decision: 'rejected', comment: 'Not this draft.', now: LATER },
  );
  assert.equal(rejected.result.status, 'rejected');
  assert.equal(reduce(rejected.state, { op: 'revise', productId: id, product: next.product, now: LATER }).status, 409);
});

test('a refusal cannot be submitted or decided, and the audit records the gate', () => {
  const added = drafted();
  const missing = reduce(added.state, { op: 'decide', productId: 'mil_0123456789abcdef', commander, decision: 'approved', now: NOW });
  assert.equal(missing.status, 404);
  const refusal = reduce(emptyState(), {
    op: 'add',
    now: NOW,
    product: { kind: 'refusal', reason: 'Refused.', codes: ['weapon-employment'], tasking: tasking() },
  });
  assert.equal(refusal.result.status, 'refused');
  assert.equal(reduce(refusal.state, { op: 'submit', productId: refusal.result.id, now: NOW }).status, 409);
  assert.equal(reduce(refusal.state, { op: 'decide', productId: refusal.result.id, commander, decision: 'approved', now: NOW }).status, 409);
  const approved = reduce(
    reduce(added.state, { op: 'submit', productId: added.result.id, now: NOW }).state,
    { op: 'decide', productId: added.result.id, commander, decision: 'approved', now: LATER },
  );
  const actions = approved.result && reduce(approved.state, { op: 'audit' }).result.audit.map((entry) => entry.action);
  assert.deepEqual(actions, ['drafted', 'submitted', 'decided']);
  assert.equal(approved.state.audit.at(-1).decision, 'approved');
});

test('an incomplete draft is not stored, and a full store refuses another', () => {
  const bad = reduce(emptyState(), { op: 'add', product: { kind: 'coa', sections: [], tasking: tasking() }, now: NOW });
  assert.equal(bad.status, 422);
  assert.equal(bad.state.products.length, 0);
  assert.equal(bad.write, false);
  const full = { products: Array.from({ length: MAX_PRODUCTS }, (_item, index) => ({ id: `x${index}` })), audit: [] };
  const overflow = reduce(full, { op: 'add', product: draftProduct('coa', tasking()).product, now: NOW });
  assert.equal(overflow.status, 409);
  assert.equal(overflow.error.code, 'full');
  assert.equal(overflow.write, false);
  const corrupt = reduce({ products: null, audit: [] }, { op: 'list' });
  assert.equal(corrupt.status, 500);
  assert.equal(corrupt.write, false);
});

test('the durable object keeps the gate across requests', async () => {
  let value;
  const gate = new MilGate({ storage: { get: async () => value, put: async (_key, next) => { value = next; } } });
  const draft = draftProduct('logistics', tasking()).product;
  const call = (action) => gate.fetch(new Request('https://mil-gate.internal/', {
    method: 'POST', body: JSON.stringify({ ...action, now: NOW }),
  }));
  const added = await (await call({ op: 'add', product: draft })).json();
  assert.equal(added.status, 201);
  assert.equal(value.products.length, 1);
  const id = added.result.id;
  assert.equal((await (await call({ op: 'submit', productId: id })).json()).result.status, 'pending');
  const decided = await (await call({ op: 'decide', productId: id, commander, decision: 'approved', comment: 'Recorded.' })).json();
  assert.equal(decided.result.status, 'approved');
  const second = await (await call({ op: 'decide', productId: id, commander, decision: 'rejected', comment: 'Too late.' })).json();
  assert.equal(second.status, 409);
  assert.equal(value.products[0].status, 'approved');
});
