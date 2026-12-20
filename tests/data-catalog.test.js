import test from 'node:test';
import assert from 'node:assert/strict';
import { PLANS, TEMPLATES, ALL_TOOLS, DATASETS, REWARD_RULES, FORECAST_PRESETS } from '../src/data.js';

test('template ids are unique and every template tool is in ALL_TOOLS', () => {
  const ids = TEMPLATES.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(ALL_TOOLS).size, ALL_TOOLS.length);
  for (const t of TEMPLATES) {
    assert.ok(t.name && t.glyph && t.role && t.example, `${t.id} has required fields`);
    for (const tool of t.tools) assert.ok(ALL_TOOLS.includes(tool), `${t.id}: unknown tool ${tool}`);
  }
});

test('plans scale up monotonically in agents and credits', () => {
  const order = ['free', 'pro', 'business', 'government'];
  assert.deepEqual(Object.keys(PLANS), order);
  for (let i = 1; i < order.length; i++) {
    assert.ok(PLANS[order[i]].agents > PLANS[order[i - 1]].agents);
    assert.ok(PLANS[order[i]].credits > PLANS[order[i - 1]].credits);
  }
});

test('datasets and forecast presets are unique and well-formed', () => {
  assert.equal(new Set(DATASETS.map(d => d.id)).size, DATASETS.length);
  for (const d of DATASETS) assert.ok(d.price > 0);
  assert.equal(new Set(FORECAST_PRESETS.map(p => p.product)).size, FORECAST_PRESETS.length);
  for (const p of FORECAST_PRESETS) assert.match(p.question, /\?$/);
});

test('reward rules are sane', () => {
  assert.ok(REWARD_RULES.dataShare > 0 && REWARD_RULES.dataShare <= 1);
  assert.ok(REWARD_RULES.sclvWeeklyCap >= REWARD_RULES.sclvPerVerified);
  for (const v of Object.values(REWARD_RULES)) assert.ok(v > 0);
});
