// Run agent eval cases from a JSON file: node scripts/eval.mjs <cases.json>
// The file is an array of { id, rubric, output }. Exits 1 if any case fails.
import { readFileSync } from 'node:fs';
import { runEvals } from '../src/eval.js';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/eval.mjs <cases.json>');
  process.exit(2);
}

const cases = JSON.parse(readFileSync(path, 'utf8'));
const summary = runEvals(cases);
for (const r of summary.results) {
  console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} (${Math.round(r.score * 100)}%)`);
  for (const c of r.checks.filter((c) => !c.ok)) console.log(`     - ${c.name}: ${c.detail}`);
}
console.log(`\n${summary.passed}/${summary.total} cases passed, mean score ${Math.round(summary.score * 100)}%`);
process.exit(summary.failed ? 1 : 0);
