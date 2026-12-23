import type { Loc, TypeDef, Value } from './types';

// ══════════════════════════════════════════════════════════════════════════════
// What the compiler produces and the virtual machine runs.
// ══════════════════════════════════════════════════════════════════════════════

/** Binary operators with a dedicated implementation; the operand of `Op.Binary`. */
export const BINARY_OPERATORS = [
  '+', '-', '*', '<', '>', '<=', '>=', '=', '<>',
  '/', 'mod', 'land', 'lor', 'lxor', 'lsl', 'lsr', 'asr',
  '+.', '-.', '*.', '/.', '**', '^', '@', '==', '!=', ':=',
];

/** A pattern whose variables are numbered in the order they are pushed. */
export type CompiledPattern =
  | { kind: 'any' }
  | { kind: 'var'; at: number }
  | { kind: 'as'; pattern: CompiledPattern; at: number }
  | { kind: 'literal'; tag: string; value: number | string | boolean }
  | { kind: 'range'; low: string; high: string }
  | { kind: 'nil' }
  | { kind: 'cons'; head: CompiledPattern; tail: CompiledPattern }
  | { kind: 'tuple' | 'array'; elements: CompiledPattern[] }
  | { kind: 'constructor'; name: string; arg?: CompiledPattern }
  | { kind: 'record'; fields: { name: string; pattern: CompiledPattern }[] }
  | { kind: 'or'; left: CompiledPattern; right: CompiledPattern };

/** A place where the debugger can stop. */
export interface StepPoint {
  kind: 'call' | 'return' | 'expression';
  loc: Loc;
}

/** The name the parser gives to the argument of `function`. */
export const UNNAMED_ARGUMENT = 'function';

/** A local variable and the instructions during which it is in scope. */
export interface LocalVariable {
  name: string;
  slot: number;
  cell: boolean;
  start: number;
  end: number;
}

/** The compiled body of a function, or of a top-level item. */
export interface Code {
  name: string;
  arity: number;
  ops: number[];
  /** Where a closure over this code finds the variables it copies. */
  captures: { name: string; local: boolean; index: number; cell: boolean }[];
  /** Source spans of the instructions that can fail or call, by increasing address. */
  spans: { address: number; loc: Loc }[];
  variables: LocalVariable[];
  steps: StepPoint[];
}

export interface RecordShape {
  /** Fields in the order they are found on the stack, from the top. */
  given: string[];
  /** Fields in declaration order, or undefined for `{ base with ... }`. */
  declared?: string[];
}

export interface GlobalName { name: string; index: number }

/** What an item adds to the summary printed after the run. */
export type Declaration =
  | { kind: 'value'; name: string; index: number; source: string }
  | { kind: 'expression' }
  | { kind: 'type' | 'exception'; name: string; text: string };

export interface CompiledItem {
  code: Code | null;
  declarations: Declaration[];
  /** The names in scope once the item has run, without the standard library. */
  scope: GlobalName[];
  /** Types and exceptions declared by the item, including inside modules. */
  types: TypeDef[];
  exceptions: string[];
}

export interface Program {
  items: CompiledItem[];
  globalCount: number;
  constants: Value[];
  names: string[];
  patterns: { pattern: CompiledPattern; count: number }[];
  records: RecordShape[];
  codes: Code[];
}

/** The span of the instruction that ends right before `address`. */
export function locationAt(code: Code, address: number): Loc | undefined {
  const { spans } = code;
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle].address < address) low = middle + 1;
    else high = middle;
  }
  return spans[low - 1]?.loc;
}
