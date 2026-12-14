#!/usr/bin/env node
// Checks the conformance corpus against the reference implementation.
//
// Every accept/NAME.ml must print exactly accept/NAME.expected when run by the
// real `ocaml`, and every reject/NAME.ml must be refused by it. This keeps the
// expected outputs honest: they describe OCaml, not this interpreter.
//
// Usage: node scripts/conformance-oracle.mjs [path-to-ocaml]

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'conformance');
const ocaml = process.argv[2] || process.env.CARAML_OCAML_PATH || 'ocaml';

const version = spawnSync(ocaml, ['-version'], { encoding: 'utf8' });
if (version.error || version.status !== 0) {
  console.error(`Cannot run '${ocaml}'. Install OCaml or pass the path to the ocaml executable.`);
  process.exit(2);
}
console.log(version.stdout.trim());

const run = (file) => spawnSync(ocaml, [file], { encoding: 'utf8', timeout: 60_000 });
const names = (group) => readdirSync(join(root, group)).filter((f) => f.endsWith('.ml')).map((f) => f.slice(0, -3)).sort();
const problems = [];

for (const name of names('accept')) {
  const result = run(join(root, 'accept', `${name}.ml`));
  const expected = readFileSync(join(root, 'accept', `${name}.expected`), 'utf8');
  if (result.status !== 0) {
    problems.push(`accept/${name}: ocaml failed\n${result.stderr.trim()}`);
  } else if (result.stdout !== expected) {
    problems.push(`accept/${name}: output differs\n  expected file: ${JSON.stringify(expected)}\n  ocaml printed: ${JSON.stringify(result.stdout)}`);
  }
}

for (const name of names('reject')) {
  const result = run(join(root, 'reject', `${name}.ml`));
  if (result.status === 0) problems.push(`reject/${name}: ocaml accepts this program`);
}

if (problems.length > 0) {
  console.error(`\n${problems.length} corpus case(s) disagree with ${ocaml}:\n`);
  for (const problem of problems) console.error(problem + '\n');
  process.exit(1);
}
console.log(`The corpus agrees with ${ocaml}: ${names('accept').length} valid programs, ${names('reject').length} rejected programs.`);
