import type { DebugMove, DebugState, MemoryState } from '../types';
import type { TopLevel } from './types';
import { displayValue } from './display';
import { BlockIds, changesBetween, takeSnapshot } from './snapshot';
import type { TypeCheckResult } from './typechecker';
import { Machine } from './vm';

// ══════════════════════════════════════════════════════════════════════════════
// Step-by-step execution, in both directions.
//
// Going back does not undo anything: the program is run again from the start
// and stopped earlier. That is exact because a run is deterministic, given the
// seed of `Random` and the readings of the clock, which are replayed. It costs
// nothing while the program runs forward, however much memory it modifies.
// ══════════════════════════════════════════════════════════════════════════════

/** Beyond this, stepping is hopeless and going back would take noticeable time. */
const MAX_STEPS = 50_000;
const MAX_DESCRIPTION = 60;

export class Debugger {
  private readonly items: TopLevel[];
  private readonly types: TypeCheckResult;
  private readonly maxRecursionDepth: number | undefined;
  private readonly seed = Math.floor(Math.random() * 0x7fffffff);
  private readonly clockReadings: number[] = [];
  private readonly total: number;
  private readonly truncated: boolean;
  /** An error reported at the end of the run, found by the type checker. */
  private readonly finalError: DebugState['error'];

  private machine: Machine;
  private ids = new BlockIds();
  /** Position of `machine`, and its memory there. */
  private index = 0;
  private memory: MemoryState;

  constructor(
    items: TopLevel[], types: TypeCheckResult, finalError?: DebugState['error'],
    options: { maxRecursionDepth?: number } = {},
  ) {
    this.items = items;
    this.types = types;
    this.finalError = finalError;
    this.maxRecursionDepth = options.maxRecursionDepth;

    // A first run counts the steps.
    const machine = this.createMachine();
    machine.runToStep(MAX_STEPS);
    this.truncated = !machine.finished;
    this.total = this.truncated ? MAX_STEPS : machine.stepCount;

    this.machine = this.createMachine();
    this.machine.runToStep(0);
    this.memory = takeSnapshot(this.machine, this.ids);
  }

  private createMachine(): Machine {
    let reading = 0;
    return new Machine(this.items, this.types, {
      steps: true,
      seed: this.seed,
      clock: () => {
        if (reading === this.clockReadings.length) this.clockReadings.push(performance.now() / 1000);
        return this.clockReadings[reading++];
      },
      maxRecursionDepth: this.maxRecursionDepth,
      maxExecutionTimeMs: 30_000,
    });
  }

  private get lastIndex(): number {
    return this.truncated ? this.total - 1 : this.total;
  }

  /** The state at the current position, without moving. */
  state(changes: string[] = []): DebugState {
    const { machine } = this;
    const step = machine.currentStep;
    return {
      index: this.index,
      total: this.lastIndex,
      truncated: this.truncated,
      step: step && { kind: step.kind, ...step.loc, description: this.describe() },
      depth: machine.frames.length,
      output: machine.outputText,
      error: this.errorAtEnd(),
      memory: this.memory,
      changes,
    };
  }

  move(move: DebugMove): DebugState {
    if ('to' in move) return this.goTo(move.to);
    const depth = this.machine.frames.length;
    // Leaving a function: stop in its caller, or at the end of the program.
    return this.forward(this.index + 1, 'over' in move ? depth : depth - 1);
  }

  private goTo(target: number): DebugState {
    const index = Math.max(0, Math.min(this.lastIndex, Math.round(target)));
    if (index < this.index) {
      this.machine = this.createMachine();
      this.ids = new BlockIds();
      this.advance(Math.max(0, index - 1));
      if (index === 0) return this.state();
    } else if (index > this.index + 1) {
      this.advance(index - 1);
    }
    return index === this.index ? this.state() : this.forward(index);
  }

  /** Moves the machine without comparing the memory before and after. */
  private advance(index: number, depth?: number): void {
    this.machine.runToStep(index, depth);
    this.index = this.machine.finished ? this.lastIndex : this.machine.stepCount - 1;
    this.memory = takeSnapshot(this.machine, this.ids);
  }

  private forward(index: number, depth?: number): DebugState {
    if (this.machine.finished) return this.state();
    if (index > this.lastIndex) return this.state();
    const before = this.memory;
    this.advance(index, depth);
    if (this.index > this.lastIndex) return this.goTo(this.lastIndex);
    return this.state(changesBetween(before, this.memory));
  }

  private describe(): string | undefined {
    const { machine } = this;
    const frame = machine.frames[machine.frames.length - 1];
    if (!frame || !machine.currentStep) return undefined;
    const shorten = (text: string) => (text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION)}…` : text);
    if (machine.currentStep.kind === 'return') {
      const value = machine.stack[machine.sp - 1];
      return value.tag === 'cell' ? undefined : shorten(`${frame.code.name} returns ${displayValue(value)}`);
    }
    if (machine.currentStep.kind === 'call') {
      const args: string[] = [];
      for (let i = frame.code.arity - 1; i >= 0; i--) {
        const value = machine.stack[frame.base + i];
        if (value.tag === 'cell') continue;
        const text = displayValue(value);
        const compound = value.tag === 'constructor' && value.value !== undefined;
        args.push(compound || text.startsWith('-') ? `(${text})` : text);
      }
      return shorten(`${frame.code.name} ${args.join(' ')}`);
    }
    return undefined;
  }

  private errorAtEnd(): DebugState['error'] {
    if (!this.machine.finished) return undefined;
    const { error } = this.machine;
    if (error) return { line: error.loc?.line ?? 0, column: error.loc?.column ?? 0, message: error.message };
    return this.finalError;
  }
}
