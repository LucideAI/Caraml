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

/** Counts the `val x : t` lines of the types corpus rather than its files. */
function countTypes() {
  const files = score('types');
  const lines = (id) => readFileSync(join(root, `${id}.expected`), 'utf8').split('\n').filter(Boolean).length;
  const all = readdirSync(join(root, 'types')).filter((f) => f.endsWith('.ml')).map((f) => `types/${f.slice(0, -3)}`);
  const total = all.reduce((sum, id) => sum + lines(id), 0);
  const failed = files.failing.reduce((sum, id) => sum + lines(id), 0);
  return { total, passing: total - failed, failing: files.failing };
}

const groups = [
  { ...score('accept'), label: 'Valid programs with the expected output', summary: 'Valid programs, output identical to `ocaml`' },
  { ...countTypes(), label: 'Inferred types identical to OCaml', summary: 'Inferred types of top-level values, identical to `ocaml`' },
  { ...score('reject'), label: 'Ill-typed programs rejected', summary: 'Ill-typed programs, rejected by the type checker' },
];
const percent = (s) => `${Math.round((100 * s.passing) / s.total)}%`;
const width = Math.max(...groups.map((g) => g.label.length)) + 1;

for (const g of groups) {
  console.log(`${`${g.label}:`.padEnd(width + 1)}${g.passing}/${g.total} (${percent(g)})`);
}
const failing = groups.flatMap((g) => g.failing);
if (failing.length > 0) {
  console.log('\nNot passing yet:');
  for (const id of failing) console.log(`  ${id}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const list = (ids) => ids.map((id) => `\`${id.split('/')[1]}\``).join(', ') || 'none';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '## OCaml conformance',
    '',
    '| Corpus | Passing | Not passing yet |',
    '| --- | --- | --- |',
    ...groups.map((g) => `| ${g.summary} | **${g.passing}/${g.total}** (${percent(g)}) | ${list(g.failing)} |`),
    '',
  ].join('\n'));
}
