// Agent eval harness: score an agent's answer against a small rubric.
// Pure functions only (no network, no model calls), so it runs in tests, in CI and in the CLI (scripts/eval.mjs).
//
// Rubric fields (all optional):
//   mustInclude: string[]   every phrase must appear (case-insensitive)
//   mustAvoid:   string[]   no phrase may appear (case-insensitive)
//   minChars:    number     output length at least this many characters
//   maxChars:    number     output length at most this many characters
//   minBullets:  number     at least this many lines that start with "- ", "* " or "1. "

const norm = (s) => String(s).toLowerCase();

/** Score one output. Returns { score, passed, checks: [{ name, ok, detail }] }. */
export function scoreOutput(output, rubric = {}) {
  if (typeof output !== 'string') throw new TypeError('output must be a string');
  if (!rubric || typeof rubric !== 'object') throw new TypeError('rubric must be an object');
  const text = output;
  const lower = norm(text);
  const checks = [];

  for (const phrase of rubric.mustInclude || []) {
    const ok = lower.includes(norm(phrase));
    checks.push({ name: `includes "${phrase}"`, ok, detail: ok ? 'found' : 'missing' });
  }
  for (const phrase of rubric.mustAvoid || []) {
    const ok = !lower.includes(norm(phrase));
    checks.push({ name: `avoids "${phrase}"`, ok, detail: ok ? 'absent' : 'present' });
  }
  if (rubric.minChars != null) {
    const ok = text.length >= rubric.minChars;
    checks.push({ name: `at least ${rubric.minChars} characters`, ok, detail: `${text.length} characters` });
  }
  if (rubric.maxChars != null) {
    const ok = text.length <= rubric.maxChars;
    checks.push({ name: `at most ${rubric.maxChars} characters`, ok, detail: `${text.length} characters` });
  }
  if (rubric.minBullets != null) {
    const bullets = text.split('\n').filter((l) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(l)).length;
    const ok = bullets >= rubric.minBullets;
    checks.push({ name: `at least ${rubric.minBullets} bullets`, ok, detail: `${bullets} bullets` });
  }

  const passedCount = checks.filter((c) => c.ok).length;
  const score = checks.length ? passedCount / checks.length : 1;
  return { score, passed: passedCount === checks.length, checks };
}

/**
 * Run a list of cases: [{ id, rubric, output }]. Returns a summary with per-case results.
 * Throws on a malformed case so a broken case file cannot pass silently.
 */
export function runEvals(cases) {
  if (!Array.isArray(cases)) throw new TypeError('cases must be an array');
  const seen = new Set();
  const results = cases.map((c, i) => {
    if (!c || typeof c.id !== 'string' || !c.id) throw new TypeError(`case ${i} needs a string id`);
    if (seen.has(c.id)) throw new TypeError(`duplicate case id "${c.id}"`);
    seen.add(c.id);
    const r = scoreOutput(c.output, c.rubric);
    return { id: c.id, ...r };
  });
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const score = total ? results.reduce((sum, r) => sum + r.score, 0) / total : 1;
  return { total, passed, failed: total - passed, score, results };
}
