#!/usr/bin/env node
// Prints the conformance score of the browser interpreter.
//
// The score is derived from the corpus and tests/conformance/known-failures.txt.
// It is exact whenever the test suite passes: src/interpreter/conformance.test.ts
// fails if a listed case passes or an unlisted case fails.

import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'conformance');

const known = readFileSync(join(root, 'known-failures.txt'), 'utf8')
  .split('\n')
  .map((line) => line.replace(/#.*/, '').trim())
  .filter(Boolean);

function score(group) {
  const cases = readdirSync(join(root, group)).filter((f) => f.endsWith('.ml')).map((f) => `${group}/${f.slice(0, -3)}`);
  const failing = cases.filter((id) => known.includes(id));
  return { total: cases.length, passing: cases.length - failing.length, failing };
}

const accept = score('accept');
const reject = score('reject');
const percent = (s) => `${Math.round((100 * s.passing) / s.total)}%`;

console.log(`Valid programs with the expected output: ${accept.passing}/${accept.total} (${percent(accept)})`);
console.log(`Ill-typed programs rejected:             ${reject.passing}/${reject.total} (${percent(reject)})`);
if (known.length > 0) {
  console.log('\nNot passing yet:');
  for (const id of [...accept.failing, ...reject.failing]) console.log(`  ${id}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const list = (ids) => ids.map((id) => `\`${id.split('/')[1]}\``).join(', ') || 'none';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '## OCaml conformance',
    '',
    '| Corpus | Passing | Not passing yet |',
    '| --- | --- | --- |',
    `| Valid programs, output identical to \`ocaml\` | **${accept.passing}/${accept.total}** (${percent(accept)}) | ${list(accept.failing)} |`,
    `| Ill-typed programs, reported as errors | **${reject.passing}/${reject.total}** (${percent(reject)}) | ${list(reject.failing)} |`,
    '',
  ].join('\n'));
}
