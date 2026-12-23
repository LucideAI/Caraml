import { Lexer } from './lexer';
import { Parser } from './parser';
import { Evaluator } from './evaluator';
import type { EvaluatorOptions } from './evaluator';
import { typecheck } from './typechecker';
import type { Diagnostic as TypeDiagnostic } from './typechecker';
import type { Diagnostic, ExecutionResult, MemoryState } from '../types';
import { OCamlError } from './types';
import type { Loc, TopLevel } from './types';

const EMPTY_MEMORY: MemoryState = { stack: [], heap: [], environment: [], typeDefinitions: [] };

function parse(source: string): TopLevel[] {
  return new Parser(new Lexer(source).tokenize()).parse();
}

function diagnostic({ loc, message }: TypeDiagnostic, prefix = ''): Diagnostic {
  return { line: loc.line, column: loc.column, endLine: loc.endLine, endColumn: loc.endColumn, message: prefix + message };
}

/** Describes an error raised while lexing or parsing. */
function syntaxDiagnostic(e: unknown): Diagnostic {
  if (e instanceof OCamlError) return { line: e.line, column: e.column, message: `${e.kind}: ${e.message}` };
  if (e instanceof RangeError) return { line: 0, column: 0, message: 'Syntax error: this program is nested too deeply to be parsed' };
  return { line: 0, column: 0, message: e instanceof Error ? e.message : 'Unknown error' };
}

/**
 * Type-checks and runs a program, like the OCaml toplevel reading a file:
 * the definitions before the first type error are executed, then the error is
 * reported.
 */
export function interpret(source: string, options?: EvaluatorOptions): ExecutionResult {
  const startTime = performance.now();

  let program: TopLevel[];
  try {
    program = parse(source);
  } catch (e: unknown) {
    return {
      output: '',
      values: [],
      errors: [syntaxDiagnostic(e)],
      memoryState: EMPTY_MEMORY,
      executionTimeMs: performance.now() - startTime,
    };
  }

  const types = typecheck(program);
  const runnable = types.error ? program.slice(0, types.error.itemIndex) : program;
  const result = new Evaluator(options).evaluate(runnable, types);

  const errors: Diagnostic[] = result.errors;
  if (types.error && errors.length === 0) errors.push(diagnostic(types.error, 'Error: '));

  return {
    ...result,
    errors,
    warnings: types.warnings.map((w) => diagnostic(w)),
    executionTimeMs: performance.now() - startTime,
  };
}

export interface Analysis {
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** The type of the innermost expression or binding at a 1-based position. */
  typeAt(line: number, column: number): { type: string; loc: Loc } | null;
}

/** Parses and type-checks a program without running it, for editor feedback. */
export function analyze(source: string): Analysis {
  let program: TopLevel[];
  try {
    program = parse(source);
  } catch (e: unknown) {
    return { errors: [syntaxDiagnostic(e)], warnings: [], typeAt: () => null };
  }
  const types = typecheck(program);
  return {
    errors: types.error ? [diagnostic(types.error, 'Error: ')] : [],
    warnings: types.warnings.map((w) => diagnostic(w)),
    typeAt: (line, column) => types.typeAt(line, column),
  };
}

// Re-export for direct access
export { Lexer } from './lexer';
export { Parser } from './parser';
export { Evaluator } from './evaluator';
export { typecheck } from './typechecker';
