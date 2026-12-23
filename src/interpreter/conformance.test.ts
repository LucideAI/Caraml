import { describe, expect, it, vi } from 'vitest';
import { analyze, interpret } from './index';

// Some programs are long to run on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

/**
 * Conformance corpus (tests/conformance).
 *
 *   accept/NAME.ml + NAME.expected   valid OCaml; stdout must match exactly
 *   types/NAME.ml + NAME.expected    valid OCaml; the inferred type of every
 *                                    top-level value must match (`val x : t`)
 *   reject/NAME.ml                   ill-typed OCaml; must be refused by the
 *                                    type checker
 *   known-failures.txt               cases the interpreter does not pass yet
 *
 * The list of known failures is a ratchet: a listed case that starts passing
 * fails the suite until it is removed from the list, and an unlisted case that
 * fails is a regression. `npm run conformance` prints the resulting score.
 */
const sources = import.meta.glob('../../tests/conformance/*/*.ml', {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;
const expectedOutputs = import.meta.glob('../../tests/conformance/*/*.expected', {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;
const knownFailuresFile = import.meta.glob('../../tests/conformance/known-failures.txt', {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;

const knownFailures = new Set(
  Object.values(knownFailuresFile)
    .join('\n')
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean),
);

interface Case { id: string; group: 'accept' | 'types' | 'reject'; source: string; expected?: string }

const cases: Case[] = Object.entries(sources)
  .map(([path, source]) => {
    const [, group, name] = /\/(accept|types|reject)\/([^/]+)\.ml$/.exec(path)!;
    const expected = expectedOutputs[path.replace(/\.ml$/, '.expected')];
    return { id: `${group}/${name}`, group: group as Case['group'], source, expected };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

/** Runs one case and returns a failure description, or null when it passes. */
function failureOf(c: Case): string | null {
  if (c.group === 'reject') {
    const { errors } = analyze(c.source);
    return errors.length > 0 ? null : 'accepted an ill-typed program';
  }
  const result = interpret(c.source);
  if (c.expected === undefined) return 'missing .expected file';
  if (result.errors.length > 0) return result.errors[0].message;
  const received = c.group === 'accept'
    ? result.output
    : result.values
      .filter((v) => v.type !== 'type' && v.type !== 'exception' && v.name !== '-')
      .map((v) => `val ${v.name} : ${v.type}\n`)
      .join('');
  if (received !== c.expected) {
    return `wrong ${c.group === 'accept' ? 'output' : 'types'}\n  expected: ${JSON.stringify(c.expected)}\n  received: ${JSON.stringify(received)}`;
  }
  return null;
}

describe('OCaml conformance corpus', () => {
  it('lists only existing cases as known failures', () => {
    const ids = new Set(cases.map((c) => c.id));
    expect([...knownFailures].filter((id) => !ids.has(id))).toEqual([]);
  });

  for (const c of cases) {
    const run = () => {
      const failure = failureOf(c);
      if (failure !== null) throw new Error(`${c.id}: ${failure}`);
    };
    if (knownFailures.has(c.id)) it.fails(c.id, run);
    else it(c.id, run);
  }
});
