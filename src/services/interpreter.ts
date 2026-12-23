import InterpreterWorker from '../interpreter/worker?worker';
import type { Request, Response } from '../interpreter/session';
import { EMPTY_MEMORY } from '../interpreter';
import type { DebugMove, DebugState, Diagnostic, ExecutionResult } from '../types';

// ══════════════════════════════════════════════════════════════════════════════
// The page's side of the interpreter's Web Worker.
// ══════════════════════════════════════════════════════════════════════════════

/** How long a program may ignore a stop request, inside one long built-in, before the worker is killed. */
const STOP_GRACE_MS = 800;

interface Pending {
  onResponse: (response: Response) => void;
  onFailure: (message: string) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  const created = new InterpreterWorker();
  created.onmessage = ({ data }: MessageEvent<Response>) => pending.get(data.id)?.onResponse(data);
  created.onerror = (event) => {
    event.preventDefault();
    restart(event.message || 'The interpreter stopped unexpectedly');
  };
  worker = created;
  return created;
}

/** Kills the worker; the requests in progress fail with `message`. */
function restart(message: string): void {
  worker?.terminate();
  worker = null;
  const failed = [...pending.values()];
  pending.clear();
  for (const { onFailure } of failed) onFailure(message);
}

function failure(message: string, output: string): ExecutionResult {
  return {
    output, values: [], errors: [{ line: 0, column: 0, message }], memoryState: EMPTY_MEMORY, executionTimeMs: 0,
  };
}

export interface RunOptions {
  maxRecursionDepth?: number;
  /** Receives everything printed so far, a few times per second. */
  onOutput?: (output: string) => void;
}

/** Runs a program in the worker. The promise never rejects: failures are in the result. */
export function runInWorker(source: string, { maxRecursionDepth, onOutput }: RunOptions = {}): Promise<ExecutionResult> {
  return new Promise((resolve) => {
    const id = nextId++;
    let output = '';
    pending.set(id, {
      onResponse: (response) => {
        if (response.type === 'output') {
          output = response.output;
          onOutput?.(output);
        } else if (response.type === 'result') {
          pending.delete(id);
          resolve(response.result);
        }
      },
      onFailure: (message) => resolve(failure(message, output)),
    });
    post({ type: 'run', id, source, maxRecursionDepth });
  });
}

/** Stops the program being run; its promise resolves with what it did so far. */
export function stopRun(): void {
  if (!worker || pending.size === 0) return;
  const running = [...pending.keys()];
  post({ type: 'stop' });
  setTimeout(() => {
    if (running.some((id) => pending.has(id))) restart('Interrupted');
  }, STOP_GRACE_MS);
}

export type DebugAnswer = { state: DebugState } | { rejected: Diagnostic };

function ask(request: (id: number) => Request): Promise<DebugAnswer> {
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, {
      onResponse: (response) => {
        pending.delete(id);
        if (response.type === 'state') resolve({ state: response.state });
        else if (response.type === 'rejected') resolve({ rejected: response.error });
      },
      onFailure: (message) => resolve({ rejected: { line: 0, column: 0, message } }),
    });
    post(request(id));
  });
}

/** Starts a step-by-step execution, stopped before its first step. */
export function startDebugging(source: string, maxRecursionDepth?: number) {
  return ask((id) => ({ type: 'debug', id, source, maxRecursionDepth }));
}

export function moveDebugger(move: DebugMove) {
  return ask((id) => ({ type: 'move', id, move }));
}

function post(request: Request): void {
  getWorker().postMessage(request);
}
