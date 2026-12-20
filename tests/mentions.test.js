import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionIn, conjureQuestion, searchQuestion } from '../src/mentions.js';

test('mentionIn recognises each trigger, including @scalus and full-width @', () => {
  assert.equal(mentionIn('@conjure will it rain'), 'conjure');
  assert.equal(mentionIn('hey @scalvs do a thing'), 'scalvs');
  assert.equal(mentionIn('@Scalus do a thing'), 'scalvs');
  assert.equal(mentionIn('＠search cats'), 'search');
  assert.equal(mentionIn('@SEARCH cats'), 'search');
});

test('mentionIn precedence: conjure > scalvs > search', () => {
  assert.equal(mentionIn('@search x @scalvs y'), 'scalvs');
  assert.equal(mentionIn('@scalvs x @conjure y'), 'conjure');
});

test('mentionIn rejects lookalikes, emails, hostnames and non-strings', () => {
  for (const t of ['mail me@search.com', 'a@conjure', '@openclaw hi', '@searching', '@scalvs-ai', '@conjure.io', 'x/@search', '']) {
    assert.equal(mentionIn(t), null, t);
  }
  for (const v of [null, undefined, 5, {}, ['@search']]) assert.equal(mentionIn(v), null);
  // a trailing sentence period is still a mention
  assert.equal(mentionIn('ask @search.'), 'search');
});

test('conjureQuestion strips the mention, leading punctuation and extra whitespace', () => {
  assert.equal(conjureQuestion('@conjure: will   BTC rise?'), 'will BTC rise?');
  assert.equal(conjureQuestion('@conjure — odds of rain'), 'odds of rain');
  assert.equal(conjureQuestion('Will it rain @conjure'), 'Will it rain');
  assert.equal(conjureQuestion('@conjure'), '');
});

test('searchQuestion keeps text before the mention', () => {
  assert.equal(searchQuestion('please @search  best pizza'), 'please best pizza');
});
