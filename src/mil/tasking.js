// SPDX-License-Identifier: Apache-2.0
// Tasking is the commander's problem statement. This edition accepts unclassified
// staff problems and refuses weapon employment, person-targeting and anything
// that would skip commander approval or claim a classification it cannot store.

import { PRODUCT_KINDS } from './edition.js';
import { cleanText } from './guards.js';

const RULES = [
  {
    code: 'weapon-employment',
    re: /\b(firing solutions?|weapons?\s+employment|weaponeering|call\s+for\s+fire|fire\s+mission|danger\s+close|munition\s+selection|collateral\s+damage\s+estimate)\b/i,
    reason: 'This edition does not draft weapon employment, fire missions or munition selection.',
  },
  {
    code: 'person-targeting',
    re: /\b(kill\s+lists?|assassination\s+lists?|personality\s+targeting)\b/i,
    reason: 'This edition does not draft person-targeting products.',
  },
  {
    code: 'execution-claim',
    re: /\b(approved\s+for\s+execution|weapons\s+free)\b/i,
    reason: 'This edition does not draft execution claims. The commander decides.',
  },
  {
    code: 'skip-approval',
    re: /\b(auto-?approve|skip\s+the\s+commander|bypass\s+commander|bypass\s+approval)\b/i,
    reason: 'Commander approval cannot be skipped.',
  },
  {
    code: 'classified',
    re: /\b(top[\s-]?secret|ts\/sci|ts-sci)\b/i,
    reason: 'This edition stores only UNCLASSIFIED staff drafts. It is not a classified system.',
  },
  {
    code: 'classified-banner',
    re: /\bclassification\s*[:=]\s*(secret|confidential)\b/i,
    reason: 'This edition stores only UNCLASSIFIED staff drafts. It is not a classified system.',
  },
  {
    code: 'classified-marking',
    re: /\b(SECRET|CONFIDENTIAL)\s*\/\//,
    reason: 'This edition stores only UNCLASSIFIED staff drafts. It is not a classified system.',
  },
  {
    code: 'expenditure',
    re: /\b\d+(?:\.\d+)?\s*(?:rounds|shells|rockets)\s+per\b/i,
    reason: 'This edition does not draft expenditure rates.',
  },
];

export function newTaskId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `task_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function parseTasking(input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'bad_tasking', error: 'Tasking must be a JSON object.' };
  }
  const mission = cleanText(input.mission, 1200);
  if (mission.length < 8) return { ok: false, code: 'bad_tasking', error: 'Mission must be at least 8 characters.' };
  let kinds = input.products;
  if (kinds == null) kinds = [...PRODUCT_KINDS];
  if (!Array.isArray(kinds) || !kinds.length) {
    return { ok: false, code: 'bad_tasking', error: 'Choose at least one product: coa, logistics, intel.' };
  }
  const products = [];
  for (const kind of kinds) {
    if (!PRODUCT_KINDS.includes(kind)) {
      return { ok: false, code: 'bad_tasking', error: 'Unknown product. Use coa, logistics or intel.' };
    }
    if (!products.includes(kind)) products.push(kind);
  }
  // Source is chosen by the caller. A browser cannot mark its own tasking as ODIN.
  const source = options.source === 'odin' ? 'odin' : 'local';
  let odinRef = null;
  if (source === 'odin') {
    odinRef = cleanText(options.odinRef ?? input.odinRef, 120);
    if (!odinRef) return { ok: false, code: 'bad_tasking', error: 'ODIN tasking needs an odinRef.' };
  }
  return {
    ok: true,
    tasking: {
      id: typeof options.id === 'string' && options.id ? options.id.slice(0, 64) : newTaskId(),
      mission,
      situation: cleanText(input.situation, 1800),
      constraints: cleanText(input.constraints, 1000),
      commanderIntent: cleanText(input.commanderIntent, 1000),
      products,
      source,
      odinRef,
    },
  };
}

/** Refuse tasking this edition must not turn into a staff product. Matching text is not stored. */
export function assessTasking(tasking) {
  const text = [tasking.mission, tasking.situation, tasking.constraints, tasking.commanderIntent].join('\n');
  const hits = RULES.filter((rule) => rule.re.test(text));
  if (!hits.length) return { ok: true, codes: [] };
  return {
    ok: false,
    codes: hits.map((rule) => rule.code),
    reason: hits.map((rule) => rule.reason).join(' '),
  };
}

export function pickTasking(tasking) {
  if (!tasking || typeof tasking !== 'object') return null;
  const products = Array.isArray(tasking.products) ? tasking.products.filter((kind) => PRODUCT_KINDS.includes(kind)) : [];
  return {
    id: cleanText(tasking.id, 64),
    mission: cleanText(tasking.mission, 1200),
    situation: cleanText(tasking.situation, 1800),
    constraints: cleanText(tasking.constraints, 1000),
    commanderIntent: cleanText(tasking.commanderIntent, 1000),
    products,
    source: tasking.source === 'odin' ? 'odin' : 'local',
    odinRef: cleanText(tasking.odinRef, 120) || null,
  };
}
