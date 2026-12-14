import { Lexer } from './lexer';
import { Parser } from './parser';
import { Evaluator } from './evaluator';
import type { EvaluatorOptions } from './evaluator';
import type { ExecutionResult, MemoryState } from '../types';
import { OCamlError } from './types';

const EMPTY_MEMORY: MemoryState = { stack: [], heap: [], environment: [], typeDefinitions: [] };

export function interpret(source: string, options?: EvaluatorOptions): ExecutionResult {
  const startTime = performance.now();
  const failed = (line: number, column: number, message: string): ExecutionResult => ({
    output: '',
    values: [],
    errors: [{ line, column, message }],
    memoryState: EMPTY_MEMORY,
    executionTimeMs: performance.now() - startTime,
  });

  try {
    const tokens = new Lexer(source).tokenize();
    const program = new Parser(tokens).parse();
    const result = new Evaluator(options).evaluate(program);
    return { ...result, executionTimeMs: performance.now() - startTime };
  } catch (e: unknown) {
    if (e instanceof OCamlError) return failed(e.line, e.column, `${e.kind}: ${e.message}`);
    if (e instanceof RangeError) return failed(0, 0, 'Syntax error: this program is nested too deeply to be parsed');
    return failed(0, 0, e instanceof Error ? e.message : 'Unknown error');
  }
}

// Re-export for direct access
export { Lexer } from './lexer';
export { Parser } from './parser';
export { Evaluator } from './evaluator';
