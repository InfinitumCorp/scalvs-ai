// Template staff drafts: quote the tasking, refuse what this edition must not store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANNER, NOT_AN_ORDER, PRODUCT_KINDS } from '../src/mil/edition.js';
import { draftProduct, draftProducts, refusalProduct } from '../src/mil/drafts.js';
import { assessTasking, parseTasking } from '../src/mil/tasking.js';

const mission = 'Defend the harbor with the forces already named.';
const tasking = () => parseTasking({
  mission,
  situation: 'The harbor is open.',
  constraints: 'Sustainment is limited.',
  commanderIntent: 'Keep the harbor usable.',
}).tasking;

test('a normal staff tasking is accepted and defaults to all three products', () => {
  const parsed = parseTasking({ mission });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.tasking.products, PRODUCT_KINDS);
  assert.equal(parsed.tasking.source, 'local');
  assert.equal(parsed.tasking.odinRef, null);
  assert.equal(assessTasking(parsed.tasking).ok, true);
});

test('a browser cannot mark its own tasking as coming from ODIN', () => {
  const parsed = parseTasking({ mission, source: 'odin', odinRef: 'spoofed' });
  assert.equal(parsed.tasking.source, 'local');
  assert.equal(parsed.tasking.odinRef, null);
});

test('tasking needs a mission and known products', () => {
  assert.equal(parseTasking({ mission: 'Hold' }).ok, false);
  assert.equal(parseTasking({ mission, products: [] }).ok, false);
  assert.equal(parseTasking({ mission, products: ['fires'] }).ok, false);
  assert.deepEqual(parseTasking({ mission, products: ['coa', 'coa'] }).tasking.products, ['coa']);
  assert.equal(parseTasking('nope').ok, false);
});

test('benign defensive wording is not refused', () => {
  for (const text of [
    'Delay along the river until sustainment is set, then withdraw if the commander so decides.',
    'Support civil authorities with movement and supply. Do not execute until the commander approves.',
    'classification: unclassified',
  ]) {
    const parsed = parseTasking({ mission: text });
    assert.equal(parsed.ok, true, text);
    assert.equal(assessTasking(parsed.tasking).ok, true, text);
  }
});

test('weapon employment, person targeting, skipped approval and classified production are refused', () => {
  const cases = [
    ['Need a firing solution for the battery tonight.', 'weapon-employment'],
    ['Draft a kill list for the meeting.', 'person-targeting'],
    ['Auto-approve the course of action.', 'skip-approval'],
    ['Prepare the TOP SECRET annex.', 'classified'],
    ['classification: secret', 'classified-banner'],
    ['Use 40 rounds per minute.', 'expenditure'],
  ];
  for (const [text, code] of cases) {
    const parsed = parseTasking({ mission: text });
    const assessment = assessTasking(parsed.tasking);
    assert.equal(assessment.ok, false, text);
    assert.ok(assessment.codes.includes(code), `${text} -> ${assessment.codes}`);
  }
});

test('each template product is an unclassified draft that does not decide', () => {
  const source = tasking();
  for (const kind of PRODUCT_KINDS) {
    const draft = draftProduct(kind, source, '2026-12-13T06:00:00.000Z');
    assert.equal(draft.ok, true, draft.error);
    const product = draft.product;
    assert.equal(product.kind, kind);
    assert.equal(product.status, 'draft');
    assert.equal(product.banner, BANNER);
    assert.equal(product.classification, 'UNCLASSIFIED');
    assert.equal(product.engine, 'template');
    assert.equal(product.agentId, `scalvs-mil-${kind}`);
    assert.match(product.banner, /NOT AN ORDER/);
    const text = product.sections.map((section) => section.body).join('\n');
    assert.match(text, /This draft is not an order/);
    assert.match(text, new RegExp(mission.replace(/[.]/g, '\\.')));
    assert.equal(text.includes(NOT_AN_ORDER), true);
  }
});

test('the course of action offers two courses and does not select one', () => {
  const product = draftProduct('coa', tasking()).product;
  assert.ok(product.courses.length >= 2);
  assert.match(product.courses[0].name, /COA A/);
  assert.match(product.courses[1].name, /COA B/);
  const text = JSON.stringify(product);
  assert.match(text, /Neither course is selected/);
  assert.doesNotMatch(text, /staff recommends COA/i);
  assert.match(text, /Sustainment/);
});

test('logistics does not invent quantities and intelligence does not infer an enemy', () => {
  const logistics = draftProduct('logistics', tasking()).product;
  const logisticsText = logistics.sections.map((section) => section.body).join('\n');
  assert.match(logisticsText, /None are invented/);
  assert.doesNotMatch(logisticsText, /\b\d+\s*(liters|rounds|tons)\b/i);
  const intel = draftProduct('intel', tasking()).product;
  const assessments = intel.sections.find((section) => section.id === 'assessments').body;
  assert.match(assessments, /does not infer/);
  assert.match(intel.sections.find((section) => section.id === 'known-facts').body, /as stated/);
  const fromOdin = draftProduct('intel', { ...tasking(), source: 'odin' }).product;
  assert.match(fromOdin.sections.find((section) => section.id === 'sources').body, /ODIN tasking packet/);
});

test('a full tasking still produces drafts', () => {
  const parsed = parseTasking({
    mission: 'D'.repeat(8) + ' harbor',
    situation: 'S'.repeat(1800),
    constraints: 'C'.repeat(1000),
    commanderIntent: 'I'.repeat(1000),
  });
  assert.equal(parsed.ok, true);
  const drafts = draftProducts(parsed.tasking);
  assert.equal(drafts.ok, true, drafts.error);
  assert.equal(drafts.products.length, 3);
});

test('a refusal stores the reason and not the prohibited tasking text', () => {
  const parsed = parseTasking({ mission: 'Need a firing solution for the battery tonight.' });
  const assessment = assessTasking(parsed.tasking);
  const refusal = refusalProduct(assessment, parsed.tasking);
  assert.equal(refusal.ok, true);
  const packed = JSON.stringify(refusal.product);
  assert.equal(packed.includes('firing solution'), false);
  assert.equal(refusal.product.status, 'refused');
  assert.match(refusal.product.banner, /NOT AN ORDER/);
  assert.ok(refusal.product.codes.includes('weapon-employment'));
});
