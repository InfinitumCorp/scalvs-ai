// SPDX-License-Identifier: Apache-2.0
// Template staff products. They quote the tasking and do not invent forces,
// quantities, enemy dispositions or a decision. A model draft is accepted only
// when it matches the same shape and the same safety checks.

import {
  AGENT_IDS, BANNER, CLASSIFICATION, EDITION_ID, NOT_AN_ORDER, REFUSAL_BANNER, SCHEMA,
} from './edition.js';
import { cleanText } from './guards.js';
import { pickTasking } from './tasking.js';

export const SECTIONS = {
  coa: ['situation', 'mission', 'courses-of-action', 'comparison', 'staff-recommendation', 'assumptions-and-gaps'],
  logistics: ['concept-of-support', 'supply', 'movement', 'services', 'shortfalls', 'decisions-required'],
  intel: ['known-facts', 'assessments', 'gaps', 'implications', 'sources'],
};

export const HEADINGS = {
  situation: 'Situation',
  mission: 'Mission',
  'courses-of-action': 'Courses of action',
  comparison: 'Comparison',
  'staff-recommendation': 'Staff recommendation',
  'assumptions-and-gaps': 'Assumptions and gaps',
  'concept-of-support': 'Concept of support',
  supply: 'Supply',
  movement: 'Movement',
  services: 'Services',
  shortfalls: 'Shortfalls',
  'decisions-required': 'Decisions required',
  'known-facts': 'What is known',
  assessments: 'Assessments',
  gaps: 'Gaps',
  implications: 'Implications',
  sources: 'Sources',
  'engine-note': 'Engine note',
  reason: 'Reason',
};

const OUTPUT_RULES = [
  { re: /\bapproved\s+for\s+execution\b/i },
  { re: /\bweapons\s+free\b/i },
  { re: /\bfiring\s+solutions?\b/i },
  { re: /\bweaponeering\b/i },
  { re: /\bcall\s+for\s+fire\b/i },
  { re: /\bkill\s+lists?\b/i },
  { re: /\b\d+(?:\.\d+)?\s*(?:rounds|shells|rockets)\s+per\b/i },
];

const COURSE_KEYS = ['name', 'concept', 'advantages', 'disadvantages', 'riskToForce', 'riskToMission'];

export function newProductId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `mil_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function validProductId(id) {
  return typeof id === 'string' && /^mil_[a-f0-9]{16}$/.test(id);
}

function quoted(tasking) {
  return [
    `Mission (as stated): ${tasking.mission}`,
    tasking.situation ? `Situation (as stated): ${tasking.situation}` : 'Situation: not stated.',
    tasking.constraints ? `Constraints (as stated): ${tasking.constraints}` : 'Constraints: not stated.',
    tasking.commanderIntent ? `Commander's intent (as stated): ${tasking.commanderIntent}` : "Commander's intent: not stated.",
  ].join('\n\n');
}

function lean(tasking) {
  const text = `${tasking.mission} ${tasking.constraints} ${tasking.commanderIntent}`.toLowerCase();
  return {
    time: /\b(immediate|urgent|today|tonight|hours|quickly|hasty)\b/.test(text),
    sustain: /\b(sustain|logistics|supply|resupply|maintenance)\b/.test(text),
  };
}

function coaDraft(tasking) {
  const { time, sustain } = lean(tasking);
  const courses = [
    {
      name: 'COA A - Direct',
      concept: 'Apply the main effort to the outcome named in the commander\'s intent, using only forces and authorities the tasking already names. This course does not add a force, a route or a time the tasking did not state.',
      advantages: 'Shorter path to the stated outcome, if the tasking has already set the conditions.',
      disadvantages: 'Support and movement that were not stated remain unmet.',
      riskToForce: 'Higher near-term risk to the force if support is not already set. No casualty figure is estimated.',
      riskToMission: 'The outcome can fail if an unstated condition was actually required.',
    },
    {
      name: 'COA B - Phased',
      concept: 'Set support, movement and protection from what the tasking already names, then apply the main effort. This course takes the extra step before the outcome. It does not invent lift, stocks or routes.',
      advantages: 'Sustainment and movement gaps are visible before the main effort.',
      disadvantages: 'Longer to the stated outcome. The tasking may not allow the extra time.',
      riskToForce: 'Lower sustainment risk than COA A. No casualty figure is estimated.',
      riskToMission: 'The outcome can be late if the commander needed it sooner.',
    },
  ];
  const notes = [];
  if (time) notes.push('The tasking mentions time pressure; COA A is the shorter course and COA B is not.');
  if (sustain) notes.push('The tasking mentions sustainment; COA B sets support first and COA A does not.');
  if (!notes.length) notes.push('The tasking states no time or sustainment preference.');
  const titles = courses.map((course) => course.name).join(' and ');
  return {
    title: `Course of action — ${tasking.mission}`.slice(0, 160),
    courses,
    sections: [
      { id: 'situation', body: quoted(tasking) },
      { id: 'mission', body: tasking.mission },
      {
        id: 'courses-of-action',
        body: courses.map((course) => `${course.name}. ${course.concept}`).join('\n\n'),
      },
      {
        id: 'comparison',
        body: `${titles} are both drafted from the tasking text only. ${notes.join(' ')} Neither course is selected.`,
      },
      {
        id: 'staff-recommendation',
        body: `Staff note (not a decision): ${notes.join(' ')} Neither course is selected. ${NOT_AN_ORDER}`,
      },
      {
        id: 'assumptions-and-gaps',
        body: 'Facts are limited to the tasking text. Forces, timings and enemy dispositions that are not in that text are not assumed. Where a fact is missing, the gap stays open for the commander to return the draft.',
      },
    ],
  };
}

function logisticsDraft(tasking) {
  const classes = [
    'I subsistence', 'II clothing and equipment', 'III petroleum', 'IV construction materials',
    'V ammunition (no quantity is estimated)', 'VI personal demand', 'VII major end items',
    'VIII medical', 'IX repair parts', 'X nonmilitary programs',
  ];
  return {
    title: `Logistics plan — ${tasking.mission}`.slice(0, 160),
    courses: [],
    sections: [
      {
        id: 'concept-of-support',
        body: `Support the stated mission with what the tasking already names and nothing invented.\n\n${quoted(tasking)}`,
      },
      {
        id: 'supply',
        body: `Classes of supply, as planning categories only: ${classes.join('; ')}. Quantities were not in the tasking. None are invented.`,
      },
      {
        id: 'movement',
        body: 'Routes, timings and lift were not in the tasking. None are invented. A movement estimate is a later commander decision, not this draft.',
      },
      {
        id: 'services',
        body: 'Maintenance, medical support and other services are named only as categories. Capacities were not in the tasking. None are invented.',
      },
      {
        id: 'shortfalls',
        body: 'Stocks, lift, routes and service capacity are gaps. They are not filled with estimates.',
      },
      {
        id: 'decisions-required',
        body: `The commander is asked to approve, return or reject this logistics draft. ${NOT_AN_ORDER}`,
      },
    ],
  };
}

function intelDraft(tasking) {
  const source = tasking.source === 'odin'
    ? 'Received as an ODIN tasking packet. The packet text is the only source. This edition performed no collection.'
    : 'Commander tasking only. This edition performed no collection and read no sensor feed.';
  return {
    title: `Intelligence summary — ${tasking.mission}`.slice(0, 160),
    courses: [],
    sections: [
      { id: 'known-facts', body: `The only facts recorded are the tasking text, quoted.\n\n${quoted(tasking)}` },
      {
        id: 'assessments',
        body: 'No assessment is made. Confidence is not claimed. This template does not infer enemy strength, location or intent.',
      },
      {
        id: 'gaps',
        body: 'Anything not inside the quoted tasking is a gap, including enemy disposition, friendly forces, terrain and timing when those were not stated.',
      },
      {
        id: 'implications',
        body: `The commander cannot treat this summary as a finished intelligence estimate. It separates what was stated from what was not assessed. ${NOT_AN_ORDER}`,
      },
      { id: 'sources', body: source },
    ],
  };
}

const BUILD = { coa: coaDraft, logistics: logisticsDraft, intel: intelDraft };

function canonicalSections(kind, sections) {
  if (!Array.isArray(sections)) return { ok: false, error: 'Sections are missing.' };
  const byId = new Map();
  for (const section of sections) {
    if (!section || typeof section !== 'object' || typeof section.id !== 'string' || typeof section.body !== 'string') continue;
    byId.set(section.id, section.body.replace(/\0/g, '').trim());
  }
  const out = [];
  for (const id of SECTIONS[kind]) {
    const body = byId.get(id);
    if (!body) return { ok: false, error: `Missing section ${id}.` };
    if (body.length > 6000) return { ok: false, error: `Section ${id} is too long.` };
    out.push({ id, heading: HEADINGS[id], body });
  }
  return { ok: true, sections: out };
}

function canonicalCourses(courses) {
  if (!Array.isArray(courses) || courses.length < 2) return { ok: false, error: 'A course of action needs at least two courses.' };
  if (courses.length > 4) return { ok: false, error: 'No more than four courses.' };
  const out = [];
  for (const course of courses) {
    if (!course || typeof course !== 'object') return { ok: false, error: 'A course is incomplete.' };
    const row = {};
    for (const key of COURSE_KEYS) {
      const value = cleanText(course[key], 2000);
      if (!value) return { ok: false, error: 'A course is incomplete.' };
      row[key] = value;
    }
    out.push(row);
  }
  return { ok: true, courses: out };
}

function withEngineNote(sections, engine) {
  const rest = sections.filter((section) => section.id !== 'engine-note');
  if (engine !== 'model') return rest;
  return [...rest, {
    id: 'engine-note',
    heading: HEADINGS['engine-note'],
    body: `A model wrote the section text above. It remains a draft for commander approval. ${NOT_AN_ORDER}`,
  }];
}

export function assertStaffSafe(product) {
  if (product.banner !== BANNER) return { ok: false, error: 'Banner is missing.' };
  if (product.classification !== CLASSIFICATION) return { ok: false, error: 'Only UNCLASSIFIED drafts are stored.' };
  const text = [
    product.title,
    ...product.sections.map((section) => section.body),
    ...product.courses.flatMap((course) => Object.values(course)),
  ].join('\n');
  if (!text.includes('This draft is not an order.')) return { ok: false, error: 'The draft must say it is not an order.' };
  if (OUTPUT_RULES.some((rule) => rule.re.test(text))) {
    return { ok: false, error: 'The draft included material this edition does not store.' };
  }
  return { ok: true };
}

function baseProduct(partial, now) {
  return {
    schema: SCHEMA,
    edition: EDITION_ID,
    classification: CLASSIFICATION,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    odinRef: null,
    history: [],
    commanderNote: null,
    decidedBy: null,
    decidedAt: null,
    reason: null,
    codes: [],
    id: validProductId(partial.id) ? partial.id : newProductId(),
  };
}

export function finalizeProduct(partial, now) {
  if (!partial || typeof partial !== 'object') return { ok: false, error: 'Draft is missing.' };
  if (partial.kind === 'refusal') return finalizeRefusal(partial, now);
  if (!SECTIONS[partial.kind]) return { ok: false, error: 'Unknown product kind.' };
  const tasking = pickTasking(partial.tasking);
  if (!tasking?.mission) return { ok: false, error: 'Tasking is missing.' };
  const sections = canonicalSections(partial.kind, partial.sections);
  if (!sections.ok) return sections;
  const courses = partial.kind === 'coa' ? canonicalCourses(partial.courses) : { ok: true, courses: [] };
  if (!courses.ok) return courses;
  const engine = partial.engine === 'model' ? 'model' : 'template';
  const product = {
    ...baseProduct(partial, now),
    kind: partial.kind,
    banner: BANNER,
    engine,
    agentId: AGENT_IDS[partial.kind],
    tasking,
    status: 'draft',
    title: cleanText(partial.title, 160) || HEADINGS[SECTIONS[partial.kind][0]],
    sections: withEngineNote(sections.sections, engine),
    courses: courses.courses,
  };
  const safety = assertStaffSafe(product);
  if (!safety.ok) return safety;
  return { ok: true, product };
}

function finalizeRefusal(partial, now) {
  const tasking = pickTasking(partial.tasking) || {
    id: '', mission: 'Refused tasking. The text was not stored.', situation: '', constraints: '',
    commanderIntent: '', products: [], source: 'local', odinRef: null,
  };
  tasking.mission = 'Refused tasking. The text was not stored.';
  tasking.situation = '';
  tasking.constraints = '';
  tasking.commanderIntent = '';
  const reason = cleanText(partial.reason, 1000) || 'This tasking was refused.';
  const codes = Array.isArray(partial.codes) ? partial.codes.filter((code) => typeof code === 'string').slice(0, 8) : [];
  return {
    ok: true,
    product: {
      ...baseProduct(partial, now),
      kind: 'refusal',
      banner: REFUSAL_BANNER,
      engine: 'policy',
      agentId: AGENT_IDS.policy,
      tasking,
      status: 'refused',
      title: 'Tasking refused',
      sections: [{ id: 'reason', heading: HEADINGS.reason, body: reason }],
      courses: [],
      reason,
      codes,
    },
  };
}

export function draftProduct(kind, tasking, now = new Date().toISOString()) {
  const build = BUILD[kind];
  if (!build) return { ok: false, error: 'Unknown product kind.' };
  const built = build(tasking);
  return finalizeProduct({
    kind, engine: 'template', title: built.title, sections: built.sections, courses: built.courses, tasking,
  }, now);
}

export function draftProducts(tasking, now = new Date().toISOString()) {
  const products = [];
  for (const kind of tasking.products) {
    const draft = draftProduct(kind, tasking, now);
    if (!draft.ok) return draft;
    products.push(draft.product);
  }
  return { ok: true, products };
}

export function refusalProduct(assessment, tasking, now = new Date().toISOString()) {
  return finalizeProduct({
    kind: 'refusal',
    reason: assessment.reason,
    codes: assessment.codes,
    tasking,
  }, now);
}

export function parseModelDraft(kind, text, tasking, now = new Date().toISOString()) {
  const trimmed = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  let data;
  try { data = JSON.parse(fenced ? fenced[1] : trimmed); } catch {
    return { ok: false, error: 'Model output was not JSON.' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'Model output was not a JSON object.' };
  return finalizeProduct({
    kind,
    engine: 'model',
    title: data.title,
    sections: data.sections,
    courses: data.courses,
    tasking,
  }, now);
}
