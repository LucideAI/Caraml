#!/usr/bin/env node
// Checks the conformance corpus against the reference implementation.
//
// With the real OCaml:
//   - every accept/NAME.ml must print exactly accept/NAME.expected (`ocaml`),
//   - every types/NAME.ml must get the types listed in types/NAME.expected
//     (`ocamlc -i`, which prints the inferred signature),
//   - every reject/NAME.ml must be refused.
// This keeps the corpus honest: it describes OCaml, not this interpreter.
//
// Usage: node scripts/conformance-oracle.mjs [path-to-ocaml] [path-to-ocamlc]

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'conformance');
const ocaml = process.argv[2] || process.env.CARAML_OCAML_PATH || 'ocaml';
const ocamlc = process.argv[3] || 'ocamlc';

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

/** The `val` items of a signature printed by `ocamlc -i`, one per line. */
function signatureValues(signature) {
  const values = [];
  let current = null;
  for (const line of signature.split('\n')) {
    if (line.startsWith('val ')) {
      current = [line];
      values.push(current);
    } else if (/^\s/.test(line) && current) {
      current.push(line); // a long type continues on indented lines
    } else {
      current = null;
    }
  }
  return values.map((lines) => lines.join(' ').replace(/\s+/g, ' ').trim() + '\n').join('');
}

for (const name of names('types')) {
  const result = spawnSync(ocamlc, ['-i', join(root, 'types', `${name}.ml`)], { encoding: 'utf8', timeout: 60_000 });
  const expected = readFileSync(join(root, 'types', `${name}.expected`), 'utf8');
  if (result.error || result.status !== 0) {
    problems.push(`types/${name}: ${ocamlc} -i failed\n${(result.stderr || String(result.error)).trim()}`);
  } else if (signatureValues(result.stdout) !== expected) {
    problems.push(`types/${name}: types differ\n  expected file:\n${expected}  ${ocamlc} -i:\n${signatureValues(result.stdout)}`);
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
console.log(`The corpus agrees with ${ocaml}: ${names('accept').length} outputs, ${names('types').length} signatures, ${names('reject').length} rejected programs.`);
