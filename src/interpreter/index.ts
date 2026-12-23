import { Lexer } from './lexer';
import { Parser } from './parser';
import { Machine } from './vm';
import type { MachineOptions } from './vm';
import { Debugger } from './debugger';
import { takeSnapshot } from './snapshot';
import { typecheck } from './typechecker';
import type { Diagnostic as TypeDiagnostic, TypeCheckResult } from './typechecker';
import type { Diagnostic, ExecutionResult, MemoryState } from '../types';
import { OCamlError } from './types';
import type { Loc, TopLevel } from './types';

export const EMPTY_MEMORY: MemoryState = {
  frames: [], omittedFrames: 0, blocks: [], truncated: false, environment: [], typeDefinitions: [],
};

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

interface Prepared {
  /** The items to run: the ones before the first type error. */
  runnable: TopLevel[];
  types: TypeCheckResult;
  typeError?: Diagnostic;
}

/** Parses and type-checks a program; returns the diagnostic of a syntax error. */
function prepare(source: string): Prepared | Diagnostic {
  let program: TopLevel[];
  try {
    program = parse(source);
  } catch (e: unknown) {
    return syntaxDiagnostic(e);
  }
  const types = typecheck(program);
  if (!types.error) return { runnable: program, types };
  return {
    runnable: program.slice(0, types.error.itemIndex),
    types,
    typeError: diagnostic(types.error, 'Error: '),
  };
}

/**
 * A program being run. Like the OCaml toplevel reading a file, it executes the
 * definitions before the first type error, then reports the error.
 */
export class Execution {
  private readonly prepared: Prepared | Diagnostic;
  private readonly machine: Machine | null;
  private readonly startTime = performance.now();

  constructor(source: string, options?: MachineOptions) {
    this.prepared = prepare(source);
    this.machine = 'types' in this.prepared
      ? new Machine(this.prepared.runnable, this.prepared.types, options)
      : null;
  }

  /** Runs for about `sliceMs`, or to the end; returns true when the program is over. */
  run(sliceMs?: number): boolean {
    return this.machine ? this.machine.run(sliceMs) : true;
  }

  /** What has been printed so far. */
  get output(): string {
    return this.machine?.outputText ?? '';
  }

  /** Ends the program where it is. */
  interrupt(): void {
    this.machine?.stop('Interrupted');
  }

  result(): ExecutionResult {
    const { machine, prepared } = this;
    const executionTimeMs = performance.now() - this.startTime;
    if (!machine || !('types' in prepared)) {
      return { output: '', values: [], errors: [prepared as Diagnostic], memoryState: EMPTY_MEMORY, executionTimeMs };
    }
    const errors: Diagnostic[] = [];
    if (machine.error) {
      const { loc, message } = machine.error;
      errors.push({ line: loc?.line ?? 0, column: loc?.column ?? 0, message });
    } else if (prepared.typeError) {
      errors.push(prepared.typeError);
    }
    return {
      output: machine.outputText,
      values: machine.summary(),
      errors,
      warnings: prepared.types.warnings.map((w) => diagnostic(w)),
      memoryState: takeSnapshot(machine),
      executionTimeMs,
    };
  }
}

/** Type-checks and runs a program to its end. */
export function interpret(source: string, options?: MachineOptions): ExecutionResult {
  const execution = new Execution(source, options);
  execution.run();
  return execution.result();
}

/** Prepares the step-by-step execution of a program, or returns the syntax error that prevents it. */
export function debug(source: string, options?: { maxRecursionDepth?: number }): Debugger | Diagnostic {
  const prepared = prepare(source);
  if (!('types' in prepared)) return prepared;
  return new Debugger(prepared.runnable, prepared.types, prepared.typeError, options);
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
export { Machine, DEFAULT_RECURSION_DEPTH } from './vm';
export { Debugger } from './debugger';
export { typecheck } from './typechecker';
