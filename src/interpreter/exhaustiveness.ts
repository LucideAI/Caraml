// ══════════════════════════════════════════════════════════════════════════════
// Exhaustiveness and redundancy of pattern matching.
//
// This is the matrix algorithm of Luc Maranget, "Warnings for pattern matching"
// (Journal of Functional Programming, 2007), which the OCaml compiler uses.
// A match is a matrix with one row per case. A pattern vector is *useful* if it
// matches a value that no row matches; then
//
//   - a match is exhaustive when the vector of wildcards is not useful, and
//   - a case is redundant when its row is not useful with respect to the rows above.
// ══════════════════════════════════════════════════════════════════════════════

/** The constructors a value of some type can be built with. */
export type Family =
  | { kind: 'finite'; constructors: { name: string; arity: number }[] }
  /** Integers, strings, exceptions...: no finite list of cases covers the type. */
  | { kind: 'infinite'; sample?: (used: Set<string>) => string };

/** A pattern reduced to what matters for coverage. */
export type Pat =
  | { kind: 'wild' }
  | { kind: 'con'; name: string; args: Pat[]; family: Family; show?: (args: string[]) => string }
  | { kind: 'or'; left: Pat; right: Pat };

export const WILD: Pat = { kind: 'wild' };
const wilds = (count: number): Pat[] => new Array<Pat>(count).fill(WILD);

type Row = Pat[];
type Con = Extract<Pat, { kind: 'con' }>;

/** Rows of `rows` that can match a value built with `con`, with its arguments exposed. */
function specialize(rows: Row[], con: Con): Row[] {
  const result: Row[] = [];
  const visit = (head: Pat, rest: Row) => {
    if (head.kind === 'wild') result.push([...wilds(con.args.length), ...rest]);
    else if (head.kind === 'or') { visit(head.left, rest); visit(head.right, rest); }
    else if (head.name === con.name) result.push([...head.args, ...rest]);
  };
  for (const row of rows) visit(row[0], row.slice(1));
  return result;
}

/** Rows of `rows` that match whatever the first value is. */
function defaultMatrix(rows: Row[]): Row[] {
  const result: Row[] = [];
  const visit = (head: Pat, rest: Row) => {
    if (head.kind === 'wild') result.push(rest);
    else if (head.kind === 'or') { visit(head.left, rest); visit(head.right, rest); }
  };
  for (const row of rows) visit(row[0], row.slice(1));
  return result;
}

/** The constructors that appear at the head of the first column. */
function headConstructors(rows: Row[]): Map<string, Con> {
  const heads = new Map<string, Con>();
  const visit = (head: Pat) => {
    if (head.kind === 'or') { visit(head.left); visit(head.right); }
    else if (head.kind === 'con' && !heads.has(head.name)) heads.set(head.name, head);
  };
  for (const row of rows) visit(row[0]);
  return heads;
}

/** When `heads` covers its whole type, one representative pattern per constructor. */
function completeSignature(heads: Map<string, Con>): Con[] | null {
  const first = heads.values().next().value;
  if (!first || first.family.kind !== 'finite') return null;
  const all: Con[] = [];
  for (const c of first.family.constructors) {
    const seen = heads.get(c.name);
    if (!seen) return null;
    all.push(seen);
  }
  return all;
}

/** Whether `vector` matches a value that no row of `rows` matches. */
export function isUseful(rows: Row[], vector: Row): boolean {
  if (vector.length === 0) return rows.length === 0;
  const [head, ...rest] = vector;

  if (head.kind === 'or') {
    return isUseful(rows, [head.left, ...rest]) || isUseful(rows, [head.right, ...rest]);
  }
  if (head.kind === 'con') {
    return isUseful(specialize(rows, head), [...head.args, ...rest]);
  }
  const complete = completeSignature(headConstructors(rows));
  if (complete) {
    return complete.some((c) => isUseful(specialize(rows, c), [...wilds(c.args.length), ...rest]));
  }
  return isUseful(defaultMatrix(rows), rest);
}

/**
 * A vector of `width` patterns matched by no row, or null when the rows are
 * exhaustive. The witness is what the warning shows as an unmatched case.
 */
function findUnmatched(rows: Row[], width: number): Row | null {
  if (width === 0) return rows.length === 0 ? [] : null;

  const heads = headConstructors(rows);
  const complete = completeSignature(heads);
  if (complete) {
    for (const c of complete) {
      const arity = c.args.length;
      const witness = findUnmatched(specialize(rows, c), arity + width - 1);
      if (witness) return [{ ...c, args: witness.slice(0, arity) }, ...witness.slice(arity)];
    }
    return null;
  }

  const witness = findUnmatched(defaultMatrix(rows), width - 1);
  if (!witness) return null;
  const sample = heads.values().next().value;
  if (!sample) return [WILD, ...witness];

  // Some constructor is missing from the column: name one for the example.
  if (sample.family.kind === 'finite') {
    const missing = sample.family.constructors.find((c) => !heads.has(c.name))!;
    // Reuse a pattern of the same family for its printer when the arity matches.
    return [{ kind: 'con', name: missing.name, args: wilds(missing.arity), family: sample.family }, ...witness];
  }
  const text = sample.family.sample?.(new Set(heads.keys()));
  return [text ? { kind: 'con', name: text, args: [], family: sample.family } : WILD, ...witness];
}

/** Prints a witness in OCaml syntax. */
export function showPat(pat: Pat): string {
  if (pat.kind === 'wild') return '_';
  if (pat.kind === 'or') return `${showPat(pat.left)} | ${showPat(pat.right)}`;
  const args = pat.args.map(showPat);
  if (pat.show) return pat.show(args);
  if (pat.name === '::') {
    const head = pat.args[0].kind === 'con' && pat.args[0].name === '::' ? `(${args[0]})` : args[0];
    return `${head} :: ${args[1]}`;
  }
  if (args.length === 0) return pat.name;
  const needsParens = (p: Pat) => p.kind === 'con' && p.args.length > 0 && !p.show;
  return `${pat.name} ${needsParens(pat.args[0]) ? `(${args[0]})` : args[0]}`;
}

export interface MatchReport {
  /** An example of a value no case matches, or null when the match is exhaustive. */
  unmatched: string | null;
  /** Indexes of the cases that can never be selected. */
  redundant: number[];
}

/**
 * Analyses the cases of a match. A case with a `when` guard may fail at run
 * time, so it never counts as covering anything.
 */
export function checkMatch(cases: { pattern: Pat; guarded: boolean }[]): MatchReport {
  const rows: Row[] = [];
  const redundant: number[] = [];
  cases.forEach((c, index) => {
    const row = [c.pattern];
    if (!isUseful(rows, row)) redundant.push(index);
    if (!c.guarded) rows.push(row);
  });
  const witness = findUnmatched(rows, 1);
  return { unmatched: witness ? showPat(witness[0]) : null, redundant };
}
