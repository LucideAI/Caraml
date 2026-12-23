import { FALSE, RuntimeError, TRUE, UNIT, OCamlError } from './types';
import type { Callback, Cell, Loc, Slot, TopLevel, Value } from './types';
import * as Op from './opcodes';
import { BINARY_OPERATORS, locationAt } from './bytecode';
import type { Code, CompiledPattern, Program, StepPoint } from './bytecode';
import { compileProgram } from './compiler';
import { displayValue } from './display';
import { OCamlException, RuntimeSupport } from './runtime';
import type { RuntimeOptions } from './runtime';
import { createStdlib } from './stdlib';
import type { ItemTypes, TypeCheckResult } from './typechecker';

// ══════════════════════════════════════════════════════════════════════════════
// The virtual machine that runs compiled programs.
//
// Everything an OCaml program needs in order to continue is in `stack`,
// `frames` and `handlers`, never in the JavaScript call stack. That is what
// lets it recurse a million calls deep, be paused between two instructions so
// that the page stays responsive, and be stopped at a step for the debugger.
// ══════════════════════════════════════════════════════════════════════════════

export interface MachineOptions extends RuntimeOptions {
  /** Maximum number of nested calls. */
  maxRecursionDepth?: number;
  /** Maximum number of calls and loop iterations. */
  maxSteps?: number;
  maxExecutionTimeMs?: number;
  /** Compile the program with the points where `runToStep` can stop. */
  steps?: boolean;
}

/** Deep enough for any reasonable program; reached in well under a second by a runaway recursion. */
export const DEFAULT_RECURSION_DEPTH = 1_000_000;
/** Calls and loop iterations executed between two looks at the clock. */
const FUEL = 50_000;

/** The activation of a function, or of a built-in that is calling OCaml functions. */
export interface Frame {
  code: Code;
  /** Address of the next instruction, kept up to date only while another frame runs. */
  pc: number;
  /** Stack position of the last argument; local variables follow. */
  base: number;
  captured: Slot[];
  /** Arguments beyond the function's arity, waiting under `base` for the function it returns. */
  extra: number;
  native: Callback | null;
}

interface Handler { frames: number; sp: number; address: number }
type Status = 'done' | 'paused' | 'stopped';

const ADD = BINARY_OPERATORS.indexOf('+');
const SUBTRACT = BINARY_OPERATORS.indexOf('-');
const MULTIPLY = BINARY_OPERATORS.indexOf('*');
const LESS = BINARY_OPERATORS.indexOf('<');
const GREATER = BINARY_OPERATORS.indexOf('>');
const LESS_EQUAL = BINARY_OPERATORS.indexOf('<=');
const GREATER_EQUAL = BINARY_OPERATORS.indexOf('>=');
const EQUAL = BINARY_OPERATORS.indexOf('=');
const NOT_EQUAL = BINARY_OPERATORS.indexOf('<>');

/** Stands for the code of a built-in in its frame. */
const nativeCode = (name: string): Code =>
  ({ name, arity: 0, ops: [], captures: [], spans: [], variables: [], steps: [] });

export class Machine extends RuntimeSupport {
  readonly program: Program;
  readonly globals: (Value | undefined)[];
  readonly stack: Slot[] = [];
  readonly frames: Frame[] = [];
  /** Number of values on the stack; what lies above is stale. */
  sp = 0;
  /** Index of the item being run, or of the next one between two items. */
  itemIndex = 0;
  finished = false;
  error: { loc: Loc | null; message: string } | null = null;
  /** Number of steps gone through, and the one the machine is stopped at. */
  stepCount = 0;
  currentStep: StepPoint | null = null;
  /** Value of the last item, once it is done. */
  private readonly expressionValues = new Map<number, Value>();
  private readonly handlers: Handler[] = [];
  private lastException: OCamlException | null = null;
  private result: Value = UNIT;
  private stopAt = Infinity;
  private stopDepth = Infinity;
  private fuel = FUEL;
  private readonly types: TypeCheckResult | undefined;
  private readonly maxRecursionDepth: number;
  private readonly maxExecutionTimeMs: number;
  private remainingSteps: number;
  private elapsedMs = 0;

  constructor(items: TopLevel[], types?: TypeCheckResult, options: MachineOptions = {}) {
    super(options);
    this.types = types;
    this.maxRecursionDepth = options.maxRecursionDepth ?? DEFAULT_RECURSION_DEPTH;
    this.maxExecutionTimeMs = options.maxExecutionTimeMs ?? 10_000;
    this.remainingSteps = options.maxSteps ?? Infinity;
    this.program = compileProgram(items, createStdlib(this).values, { steps: options.steps });
    this.globals = new Array(this.program.globalCount).fill(undefined);
  }

  // ── Driving the machine ─────────────────────────────────────────────────
  /**
   * Runs for about `sliceMs`, or to the end. Returns true when the program is
   * over; `error` tells how it ended.
   */
  run(sliceMs = Infinity): boolean {
    const start = performance.now();
    const before = this.elapsedMs;
    while (!this.finished) {
      this.refuel();
      const status = this.advance();
      const spent = performance.now() - start;
      this.elapsedMs = before + spent;
      if (status !== 'paused') break;
      if (this.elapsedMs > this.maxExecutionTimeMs) {
        this.stop(`Runtime error: Execution time limit exceeded (${this.maxExecutionTimeMs / 1000}s)`);
      } else if (this.remainingSteps <= 0) {
        this.stop('Runtime error: Maximum execution steps exceeded (possible infinite loop)');
      } else if (spent >= sliceMs) {
        break;
      }
    }
    return this.finished;
  }

  /**
   * Runs until the step numbered `target` (or the first one after it reached
   * with at most `depth` frames), the end of the program, or the time limit.
   */
  runToStep(target: number, depth = Infinity): void {
    this.stopAt = target;
    this.stopDepth = depth;
    this.run();
    this.stopAt = Infinity;
    this.stopDepth = Infinity;
  }

  /** Ends the program where it is, as if it had failed there. */
  stop(message: string): void {
    this.endWith(this.currentLocation(), message);
  }

  private refuel(): void {
    this.fuel = Math.min(FUEL, this.remainingSteps);
    this.remainingSteps -= this.fuel;
  }

  private advance(): Status {
    for (;;) {
      if (this.frames.length === 0) {
        if (this.itemIndex >= this.program.items.length) {
          this.finished = true;
          this.currentStep = null;
          return 'done';
        }
        const item = this.program.items[this.itemIndex];
        item.types.forEach((def) => this.registerType(def));
        item.exceptions.forEach((name) => this.registerException(name));
        if (!item.code) {
          this.itemIndex++;
          continue;
        }
        this.sp = 0;
        this.frames.push({ code: item.code, pc: 0, base: 0, captured: [], extra: 0, native: null });
      }
      try {
        const status = this.execute();
        if (status !== 'done') return status;
      } catch (e: unknown) {
        this.reportError(e);
        return 'done';
      }
      this.expressionValues.set(this.itemIndex, this.result);
      this.itemIndex++;
    }
  }

  private reportError(e: unknown): void {
    if (e instanceof OCamlError) {
      const loc = e.line > 0 ? { line: e.line, column: e.column, endLine: 0, endColumn: 0 } : this.currentLocation();
      this.endWith(loc, `${e.kind}: ${e.message}`);
    } else if (e instanceof RangeError) {
      this.endWith(this.currentLocation(), 'Out of memory: a value is too large for the browser');
    } else {
      this.endWith(null, `Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private endWith(loc: Loc | null, message: string): void {
    this.error = { loc, message };
    this.finished = true;
    this.currentStep = null;
  }

  /** The place in the source of the innermost OCaml frame. */
  private currentLocation(): Loc | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const { code, pc, native } = this.frames[i];
      if (!native) return locationAt(code, pc) ?? null;
    }
    return null;
  }

  // ── Results ─────────────────────────────────────────────────────────────
  get outputText(): string {
    return this.output.join('');
  }

  /** The summary of the definitions, as the toplevel prints it, in their final state. */
  summary(): { name: string; type: string; value: string }[] {
    const lines: { name: string; type: string; value: string }[] = [];
    const add = (name: string, value: Value | undefined, type: string | undefined) => {
      if (value) lines.push({ name, type: type ?? this.inferType(value), value: displayValue(value) });
    };
    for (let i = 0; i < this.itemIndex; i++) {
      const itemTypes: ItemTypes | undefined = this.types?.items[i];
      for (const d of this.program.items[i].declarations) {
        if (d.kind === 'value') {
          add(d.name, this.globals[d.index], itemTypes?.kind === 'values' ? itemTypes.types.get(d.source) : undefined);
        } else if (d.kind === 'expression') {
          const value = this.expressionValues.get(i);
          if (value?.tag !== 'unit') add('-', value, itemTypes?.kind === 'expr' ? itemTypes.type : undefined);
        } else {
          lines.push({ name: d.name, type: d.kind, value: d.text });
        }
      }
    }
    return lines;
  }

  /** The top-level values in scope, with the type the checker gave them. */
  visibleGlobals(): { name: string; value: Value; type: string }[] {
    const item = this.program.items[this.finished && !this.error ? this.program.items.length - 1 : this.itemIndex - 1];
    const visible: { name: string; value: Value; type: string }[] = [];
    for (const { name, index } of item?.scope ?? []) {
      const value = this.globals[index];
      if (value) visible.push({ name, value, type: this.types?.globals.get(name) ?? this.inferType(value) });
    }
    return visible;
  }

  get declaredTypes() {
    return this.typeDefs;
  }

  // ── The interpreter loop ────────────────────────────────────────────────
  /**
   * Executes instructions until the item is over, the fuel runs out, or a step
   * is reached. The registers are local variables, for speed; they are written
   * back to the machine whenever something else may look at them.
   */
  private execute(): Status {
    const { stack, frames, globals, handlers } = this;
    const { constants, names, patterns, records, codes } = this.program;
    let frame = frames[frames.length - 1];
    let ops = frame.code.ops;
    let pc = frame.pc;
    let base = frame.base;
    let captured = frame.captured;
    let sp = this.sp;

    for (;;) {
      try {
        for (;;) {
          switch (ops[pc++]) {
            case Op.Const:
              stack[sp++] = constants[ops[pc++]];
              break;
            case Op.Local:
              stack[sp++] = stack[base + ops[pc++]];
              break;
            case Op.LocalCell:
              stack[sp++] = contents(stack[base + ops[pc++]]);
              break;
            case Op.Captured:
              stack[sp++] = captured[ops[pc++]];
              break;
            case Op.CapturedCell:
              stack[sp++] = contents(captured[ops[pc++]]);
              break;
            case Op.Global: {
              const value = globals[ops[pc++]];
              if (value === undefined) throw new RuntimeError(UNDEFINED_RECURSIVE_VALUE);
              stack[sp++] = value;
              break;
            }
            case Op.SetGlobal:
              globals[ops[pc++]] = stack[--sp] as Value;
              break;
            case Op.NewCell:
              stack[sp++] = { tag: 'cell' };
              break;
            case Op.SetCell: {
              const value = stack[--sp] as Value;
              (stack[base + ops[pc++]] as Cell).value = value;
              break;
            }
            case Op.Closure: {
              const code = codes[ops[pc++]];
              const { captures } = code;
              const variables: Slot[] = new Array(captures.length);
              for (let i = 0; i < captures.length; i++) {
                const { local, index } = captures[i];
                variables[i] = local ? stack[base + index] : captured[index];
              }
              stack[sp++] = { tag: 'fun', code, captured: variables, args: NO_ARGUMENTS };
              break;
            }

            // ── Calls ─────────────────────────────────────────────────────
            case Op.Call: {
              const argc = ops[pc++];
              const func = stack[--sp] as Value;
              frame.pc = pc;
              if (func.tag === 'fun' && func.args.length === 0 && func.code.arity === argc) {
                if (frames.length >= this.maxRecursionDepth) this.overflow();
                base = sp - argc;
                captured = func.captured;
                frame = { code: func.code, pc: 0, base, captured, extra: 0, native: null };
                frames.push(frame);
                ops = func.code.ops;
                pc = 0;
              } else {
                this.sp = sp;
                this.transfer(func, argc, UNIT);
                frame = frames[frames.length - 1];
                ({ base, captured, pc } = frame);
                ops = frame.code.ops;
                sp = this.sp;
              }
              if (--this.fuel < 0) {
                frame.pc = pc;
                this.sp = sp;
                return 'paused';
              }
              break;
            }
            case Op.TailCall: {
              const argc = ops[pc++];
              const func = stack[--sp] as Value;
              frame.pc = pc;
              if (func.tag === 'fun' && func.args.length === 0 && func.code.arity === argc) {
                // The arguments replace those of the current call.
                const from = sp - argc;
                for (let i = 0; i < argc; i++) stack[base + i] = stack[from + i];
                sp = base + argc;
                captured = func.captured;
                frame.code = func.code;
                frame.captured = captured;
                ops = func.code.ops;
                pc = 0;
              } else {
                this.sp = sp;
                this.transfer(func, argc, UNIT);
                frame = frames[frames.length - 1];
                ({ base, captured, pc } = frame);
                ops = frame.code.ops;
                sp = this.sp;
              }
              if (--this.fuel < 0) {
                frame.pc = pc;
                this.sp = sp;
                return 'paused';
              }
              break;
            }
            case Op.Return: {
              const value = stack[sp - 1] as Value;
              const { extra } = frame;
              sp = base;
              frames.pop();
              if (frames.length === 0) {
                this.result = value;
                return 'done';
              }
              frame = frames[frames.length - 1];
              if (extra === 0 && frame.native === null) {
                stack[sp++] = value;
              } else {
                this.sp = sp;
                this.transfer(extra > 0 ? value : null, extra, value);
                frame = frames[frames.length - 1];
                sp = this.sp;
              }
              ({ base, captured, pc } = frame);
              ops = frame.code.ops;
              break;
            }

            // ── Control ───────────────────────────────────────────────────
            case Op.Jump:
              pc = ops[pc];
              break;
            case Op.Loop:
              pc = ops[pc];
              if (--this.fuel < 0) {
                frame.pc = pc;
                this.sp = sp;
                return 'paused';
              }
              break;
            case Op.JumpIfFalse: {
              const condition = stack[--sp];
              if (condition === TRUE) pc++;
              else if (condition === FALSE) pc = ops[pc];
              else notABoolean();
              break;
            }
            case Op.JumpIfFalseKeep:
              if (stack[sp - 1] === FALSE) pc = ops[pc];
              else { sp--; pc++; }
              break;
            case Op.JumpIfTrueKeep:
              if (stack[sp - 1] === TRUE) pc = ops[pc];
              else { sp--; pc++; }
              break;
            case Op.Pop:
              sp -= ops[pc++];
              break;
            case Op.Slide: {
              const count = ops[pc++];
              stack[sp - 1 - count] = stack[sp - 1];
              sp -= count;
              break;
            }

            // ── Pattern matching ──────────────────────────────────────────
            case Op.Match: {
              const { pattern, count } = patterns[ops[pc]];
              if (matches(pattern, stack[sp - 1] as Value, stack, sp)) {
                sp += count;
                pc += 2;
              } else {
                pc = ops[pc + 1];
              }
              break;
            }
            case Op.Bind: {
              const { pattern, count } = patterns[ops[pc++]];
              if (!matches(pattern, stack[sp - 1] as Value, stack, sp)) {
                this.raise('Match_failure', sourcePosition(locationAt(frame.code, pc)));
              }
              sp += count;
              break;
            }
            case Op.MatchFailure:
              this.raise('Match_failure', sourcePosition(locationAt(frame.code, pc)));
              break;

            // ── Exceptions ────────────────────────────────────────────────
            case Op.PushHandler:
              handlers.push({ frames: frames.length, sp, address: ops[pc++] });
              break;
            case Op.PopHandler:
              handlers.pop();
              break;
            case Op.Reraise: {
              // Keep the place where the exception was first raised.
              const value = stack[sp - 1] as Value;
              throw this.lastException?.value === value ? this.lastException : new OCamlException(value);
            }

            // ── Data ──────────────────────────────────────────────────────
            case Op.Cons: {
              const head = stack[--sp] as Value;
              const tail = stack[sp - 1] as Value;
              if (tail.tag !== 'cons' && tail.tag !== 'nil') {
                throw new RuntimeError('The right-hand side of `::` must be a list');
              }
              stack[sp - 1] = { tag: 'cons', head, tail };
              break;
            }
            case Op.Tuple: {
              const elements = popMany(stack, sp, ops[pc]);
              sp -= ops[pc++];
              stack[sp++] = { tag: 'tuple', elements };
              break;
            }
            case Op.Array: {
              const elements = popMany(stack, sp, ops[pc]);
              sp -= ops[pc++];
              stack[sp++] = this.allocArray(elements);
              break;
            }
            case Op.Constructor:
              stack[sp - 1] = { tag: 'constructor', name: names[ops[pc++]], value: stack[sp - 1] as Value };
              break;
            case Op.Record: {
              const { given, declared } = records[ops[pc++]];
              let fields: Map<string, Value>;
              if (declared) {
                // Fields are stored in declaration order, which is how OCaml prints them.
                fields = new Map(declared.map((name) => [name, UNIT]));
              } else {
                const original = stack[--sp] as Value;
                if (original.tag !== 'record') throw new RuntimeError('`with` expects a record');
                fields = new Map(original.fields);
              }
              for (const name of given) {
                if (!fields.has(name)) throw new RuntimeError(`This record has no field ${name}`);
                fields.set(name, stack[--sp] as Value);
              }
              stack[sp++] = { tag: 'record', fields };
              break;
            }
            case Op.Field: {
              const name = names[ops[pc++]];
              const record = stack[sp - 1] as Value;
              const value = record.tag === 'record' ? record.fields.get(name) : undefined;
              if (value === undefined) {
                throw new RuntimeError(`Cannot read field ${name} of a value of type ${this.inferType(record)}`);
              }
              stack[sp - 1] = value;
              break;
            }
            case Op.SetField: {
              const name = names[ops[pc++]];
              const record = stack[--sp] as Value;
              if (record.tag !== 'record' || !record.fields.has(name)) {
                throw new RuntimeError(`Cannot assign field ${name}`);
              }
              record.fields.set(name, stack[sp - 1] as Value);
              stack[sp - 1] = UNIT;
              break;
            }
            case Op.Index: {
              const target = stack[--sp] as Value;
              const index = stack[sp - 1] as Value;
              if (index.tag !== 'int') throw new RuntimeError('An index must be an int');
              const i = index.value;
              if (ops[pc++] === 0) {
                if (target.tag !== 'array') throw new RuntimeError(`.( ) expects an array, not ${this.inferType(target)}`);
                if (i < 0 || i >= target.elements.length) this.outOfBounds();
                stack[sp - 1] = target.elements[i];
              } else {
                if (target.tag !== 'string') throw new RuntimeError(`.[ ] expects a string, not ${this.inferType(target)}`);
                if (i < 0 || i >= target.value.length) this.outOfBounds();
                stack[sp - 1] = { tag: 'char', value: target.value[i] };
              }
              break;
            }
            case Op.SetIndex: {
              const target = stack[--sp] as Value;
              const index = stack[--sp] as Value;
              if (target.tag !== 'array') throw new RuntimeError(`.( ) expects an array, not ${this.inferType(target)}`);
              if (index.tag !== 'int') throw new RuntimeError('An index must be an int');
              if (index.value < 0 || index.value >= target.elements.length) this.outOfBounds();
              target.elements[index.value] = stack[sp - 1] as Value;
              stack[sp - 1] = UNIT;
              break;
            }
            case Op.Deref: {
              const ref = stack[sp - 1] as Value;
              if (ref.tag !== 'ref') throw new RuntimeError(`! expects a reference, not ${this.inferType(ref)}`);
              stack[sp - 1] = ref.value;
              break;
            }
            case Op.Negate: {
              const value = stack[sp - 1] as Value;
              if (value.tag === 'int') stack[sp - 1] = { tag: 'int', value: 0 - value.value };
              else if (value.tag === 'float') stack[sp - 1] = { tag: 'float', value: -value.value };
              else throw new RuntimeError(`Cannot negate a value of type ${this.inferType(value)}`);
              break;
            }
            case Op.Binary: {
              const operator = ops[pc++];
              const left = stack[--sp] as Value;
              const right = stack[sp - 1] as Value;
              if (left.tag === 'int' && right.tag === 'int') {
                const x = left.value;
                const y = right.value;
                let result: Value | undefined;
                switch (operator) {
                  case ADD: result = { tag: 'int', value: x + y }; break;
                  case SUBTRACT: result = { tag: 'int', value: x - y }; break;
                  case MULTIPLY: result = { tag: 'int', value: x * y }; break;
                  case LESS: result = x < y ? TRUE : FALSE; break;
                  case GREATER: result = x > y ? TRUE : FALSE; break;
                  case LESS_EQUAL: result = x <= y ? TRUE : FALSE; break;
                  case GREATER_EQUAL: result = x >= y ? TRUE : FALSE; break;
                  case EQUAL: result = x === y ? TRUE : FALSE; break;
                  case NOT_EQUAL: result = x !== y ? TRUE : FALSE; break;
                }
                if (result) {
                  stack[sp - 1] = result;
                  break;
                }
              }
              stack[sp - 1] = this.primitive(BINARY_OPERATORS[operator], left, right)!;
              break;
            }

            // ── Loops ─────────────────────────────────────────────────────
            case Op.ForTest: {
              const slot = base + ops[pc];
              const counter = stack[slot] as Value;
              const bound = stack[slot + 1] as Value;
              if (counter.tag !== 'int' || bound.tag !== 'int') {
                throw new RuntimeError('The bounds of a `for` loop must be ints');
              }
              const inside = ops[pc + 1] === 1 ? counter.value <= bound.value : counter.value >= bound.value;
              pc = inside ? pc + 3 : ops[pc + 2];
              break;
            }
            case Op.ForNext: {
              const slot = base + ops[pc];
              stack[slot] = { tag: 'int', value: (stack[slot] as { value: number }).value + ops[pc + 1] };
              pc += 2;
              break;
            }

            // ── Others ────────────────────────────────────────────────────
            case Op.Assert:
              if (stack[sp - 1] !== TRUE) {
                this.raise('Assert_failure', sourcePosition(locationAt(frame.code, pc)));
              }
              stack[sp - 1] = UNIT;
              break;
            case Op.Fail:
              throw new RuntimeError(names[ops[pc++]]);
            case Op.Step: {
              const step = frame.code.steps[ops[pc++]];
              if (this.stepCount++ >= this.stopAt && frames.length <= this.stopDepth) {
                frame.pc = pc;
                this.sp = sp;
                this.currentStep = step;
                return 'stopped';
              }
              break;
            }
          }
        }
      } catch (e: unknown) {
        // The failing frame is still on top: calls save its address first.
        if (frames[frames.length - 1] === frame && !frame.native) frame.pc = pc;
        if (e instanceof OCamlError && e.line === 0) {
          const loc = this.currentLocation();
          if (loc) ({ line: e.line, column: e.column } = loc);
        }
        const handler = e instanceof OCamlException ? handlers.pop() : undefined;
        if (!handler) {
          this.sp = sp;
          throw e;
        }
        const exception = e as OCamlException;
        this.lastException = exception;
        frames.length = handler.frames;
        frame = frames[frames.length - 1];
        ({ base, captured } = frame);
        ops = frame.code.ops;
        pc = handler.address;
        sp = handler.sp;
        stack[sp++] = exception.value;
      }
    }
  }

  /**
   * The general case of calls and returns. Either applies `func` to the `argc`
   * arguments on top of the stack or, when `func` is null, returns `value` to
   * the current frame. It stops once a frame is ready to execute instructions;
   * built-ins calling each other are handled by looping here, so they do not
   * nest JavaScript calls either.
   */
  private transfer(func: Value | null, argc: number, value: Value): void {
    const { stack, frames } = this;
    for (;;) {
      if (func) {
        switch (func.tag) {
          case 'fun': {
            const { code, args } = func;
            const missing = code.arity - args.length;
            if (argc < missing) {
              value = { ...func, args: [...args, ...popMany(stack, this.sp, argc)] };
              this.sp -= argc;
              func = null;
              break;
            }
            if (frames.length >= this.maxRecursionDepth) this.overflow();
            for (let i = args.length - 1; i >= 0; i--) stack[this.sp++] = args[i];
            frames.push({
              code, pc: 0, base: this.sp - code.arity, captured: func.captured, extra: argc - missing, native: null,
            });
            return;
          }
          case 'builtin': {
            const missing = func.arity - func.applied.length;
            const taken = Math.min(argc, missing);
            const args = [...func.applied, ...popMany(stack, this.sp, taken)];
            this.sp -= taken;
            argc -= taken;
            if (taken < missing) {
              value = { ...func, applied: args };
              func = null;
            } else if (func.calls) {
              if (frames.length >= this.maxRecursionDepth) this.overflow();
              frames.push({
                code: nativeCode(func.label), pc: 0, base: this.sp, captured: [], extra: argc, native: func.fn(args),
              });
              value = UNIT; // ignored by the first `next`
              func = null;
            } else {
              value = func.fn(args);
              func = argc > 0 ? value : null;
            }
            break;
          }
          default:
            if (func.tag !== 'constructor' || func.value !== undefined) {
              throw new RuntimeError(
                `This expression has type ${this.inferType(func)}: it is not a function and cannot be applied`,
              );
            }
            value = { tag: 'constructor', name: func.name, value: stack[--this.sp] as Value };
            func = --argc > 0 ? value : null;
        }
      } else {
        const frame = frames[frames.length - 1];
        if (!frame.native) {
          stack[this.sp++] = value;
          return;
        }
        const next = frame.native.next(value);
        if (next.done) {
          frames.pop();
          value = next.value;
          argc = frame.extra;
          func = argc > 0 ? value : null;
        } else {
          func = next.value[0];
          argc = next.value.length - 1;
          for (let i = argc; i > 0; i--) stack[this.sp++] = next.value[i];
        }
      }
    }
  }

  private overflow(): never {
    throw new RuntimeError(`Stack overflow: maximum recursion depth exceeded (${this.maxRecursionDepth})`);
  }

  private outOfBounds(): never {
    return this.raise('Invalid_argument', { tag: 'string', value: 'index out of bounds' });
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────
const NO_ARGUMENTS: Value[] = [];
const UNDEFINED_RECURSIVE_VALUE = 'This recursive value is used before it is defined';

function contents(slot: Slot): Value {
  const { value } = slot as Cell;
  if (value === undefined) throw new RuntimeError(UNDEFINED_RECURSIVE_VALUE);
  return value;
}

function notABoolean(): never {
  throw new RuntimeError('This expression should be a bool');
}

/** The `count` values on top of the stack, the top one first. */
function popMany(stack: Slot[], sp: number, count: number): Value[] {
  const values: Value[] = new Array(count);
  for (let i = 0; i < count; i++) values[i] = stack[sp - 1 - i] as Value;
  return values;
}

/** The argument of `Match_failure` and `Assert_failure`. */
function sourcePosition(loc: Loc | undefined): Value {
  return {
    tag: 'tuple',
    elements: [
      { tag: 'string', value: '//toplevel//' },
      { tag: 'int', value: loc?.line ?? 0 },
      { tag: 'int', value: (loc?.column ?? 1) - 1 },
    ],
  };
}

/** Matches `value`, writing the variables of the pattern to the stack from `base`. */
function matches(pattern: CompiledPattern, value: Value, stack: Slot[], base: number): boolean {
  for (;;) {
    switch (pattern.kind) {
      case 'any':
        return true;
      case 'var':
        stack[base + pattern.at] = value;
        return true;
      case 'as':
        stack[base + pattern.at] = value;
        pattern = pattern.pattern;
        break;
      case 'constructor':
        if (value.tag !== 'constructor' || value.name !== pattern.name) return false;
        if (!pattern.arg) return true;
        if (value.value === undefined) return false;
        value = value.value;
        pattern = pattern.arg;
        break;
      case 'nil':
        return value.tag === 'nil';
      case 'cons':
        if (value.tag !== 'cons' || !matches(pattern.head, value.head, stack, base)) return false;
        value = value.tail;
        pattern = pattern.tail;
        break;
      case 'tuple': case 'array': {
        if (value.tag !== pattern.kind || value.elements.length !== pattern.elements.length) return false;
        for (let i = 0; i < pattern.elements.length; i++) {
          if (!matches(pattern.elements[i], value.elements[i], stack, base)) return false;
        }
        return true;
      }
      case 'literal':
        return value.tag === pattern.tag && (value as { value?: unknown }).value === pattern.value;
      case 'range':
        return value.tag === 'char' && value.value >= pattern.low && value.value <= pattern.high;
      case 'record':
        if (value.tag !== 'record') return false;
        for (const field of pattern.fields) {
          const content = value.fields.get(field.name);
          if (content === undefined || !matches(field.pattern, content, stack, base)) return false;
        }
        return true;
      case 'or':
        if (matches(pattern.left, value, stack, base)) return true;
        pattern = pattern.right;
        break;
    }
  }
}
