import type { DebugMove, DebugState, Diagnostic, ExecutionResult } from '../types';
import { debug, Debugger, Execution } from './index';

// ══════════════════════════════════════════════════════════════════════════════
// What the Web Worker does, independently of being in one: it answers requests,
// and keeps reading them while a program runs.
// ══════════════════════════════════════════════════════════════════════════════

export type Request =
  | { type: 'run'; id: number; source: string; maxRecursionDepth?: number }
  /** Ends the program being run, which answers with what it did so far. */
  | { type: 'stop' }
  | { type: 'debug'; id: number; source: string; maxRecursionDepth?: number }
  | { type: 'move'; id: number; move: DebugMove };

export type Response =
  | { type: 'output'; id: number; output: string }
  | { type: 'result'; id: number; result: ExecutionResult }
  | { type: 'state'; id: number; state: DebugState }
  /** The program cannot be debugged: it has a syntax error. */
  | { type: 'rejected'; id: number; error: Diagnostic };

/** How long the program runs between two looks at the incoming messages. */
const SLICE_MS = 30;
const OUTPUT_INTERVAL_MS = 100;
/** The user can stop a program at any time, so this only catches forgotten ones. */
const MAX_EXECUTION_TIME_MS = 60_000;

/** Lets the messages received in the meantime be handled. */
const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

export class Session {
  private readonly send: (response: Response) => void;
  private stopRequested = false;
  private debugger: Debugger | null = null;

  constructor(send: (response: Response) => void) {
    this.send = send;
  }

  async handle(request: Request): Promise<void> {
    switch (request.type) {
      case 'run': return this.run(request.id, request.source, request.maxRecursionDepth);
      case 'stop':
        this.stopRequested = true;
        return;
      case 'debug': {
        const result = debug(request.source, { maxRecursionDepth: request.maxRecursionDepth });
        if (result instanceof Debugger) {
          this.debugger = result;
          this.send({ type: 'state', id: request.id, state: result.state() });
        } else {
          this.debugger = null;
          this.send({ type: 'rejected', id: request.id, error: result });
        }
        return;
      }
      case 'move':
        if (this.debugger) this.send({ type: 'state', id: request.id, state: this.debugger.move(request.move) });
    }
  }

  private async run(id: number, source: string, maxRecursionDepth?: number): Promise<void> {
    this.stopRequested = false;
    const execution = new Execution(source, { maxRecursionDepth, maxExecutionTimeMs: MAX_EXECUTION_TIME_MS });
    let sentAt = performance.now();
    let sentLength = 0;
    while (!execution.run(SLICE_MS)) {
      await nextTask();
      if (this.stopRequested) {
        execution.interrupt();
        break;
      }
      if (performance.now() - sentAt > OUTPUT_INTERVAL_MS) {
        const { output } = execution;
        if (output.length > sentLength) this.send({ type: 'output', id, output });
        sentAt = performance.now();
        sentLength = output.length;
      }
    }
    this.send({ type: 'result', id, result: execution.result() });
  }
}
