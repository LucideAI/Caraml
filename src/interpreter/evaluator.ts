import {
  Environment, OCamlError, RuntimeError, NO_LOC, UNIT, NIL, TRUE, FALSE,
  listFromArray,
} from './types';
import type {
  Expr, TopLevel, Pattern, LetBinding, MatchCase, Loc, TypeDef, TryNode,
  Value, VFun, VRef, VArray, VHashtbl, VList, VRecord,
} from './types';
import type { MemoryState, StackFrame as StackFrameType, VariableInfo, HeapObject } from '../types';
import { displayValue } from './display';
import { typeDefBodyToString, typeDefHead, typeDefToString, typeToString } from './format';
import { installStdlib } from './stdlib';
import type { Runtime } from './stdlib';
import type { ItemTypes, TypeCheckResult } from './typechecker';

// ═══════════════════════════════════════════════════════════════════════════
// OCaml Evaluator
// ═══════════════════════════════════════════════════════════════════════════

export interface EvaluatorOptions {
  /** Maximum depth of non-tail calls. */
  maxRecursionDepth?: number;
  maxSteps?: number;
  maxExecutionTimeMs?: number;
}

/** An OCaml exception in flight; `value` is the exception constructor. */
export class OCamlException extends OCamlError {
  value: Value;
  constructor(value: Value, loc: Loc = NO_LOC) {
    super(displayValue(value), loc.line, loc.column, 'Exception');
    this.value = value;
  }
}

interface Frame { name: string; loc: Loc; env: Environment }
/** Expression kinds handled by `eval` itself because they have a tail position or are hot. */
type TailExprKind =
  | 'literal' | 'unit' | 'var' | 'fun' | 'if' | 'sequence' | 'let' | 'match' | 'try'
  | 'app' | 'binop' | 'localopen' | 'annot';
type OtherExpr = Exclude<Expr, { kind: TailExprKind }>;
type HeapValue = VRef | VArray | VHashtbl;
/** A line of the toplevel summary: either a bound value or fixed text (types, modules). */
interface DeclaredValue { name: string; type: string; text: string; value?: Value; staticType?: string }

/** Parameter name used by the `function` desugaring; hidden from the memory view. */
const HIDDEN_NAME = 'function';
const MAX_HEAP_SHOWN = 500;

const isLetter = (code: number) =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95;

export class Evaluator implements Runtime {
  private env: Environment;
  private output: string[] = [];
  private callStack: Frame[] = [];
  private heap: HeapValue[] = [];
  private nextHeapId = 1;
  private typeDefs: TypeDef[] = [];
  /** Constructor name -> position in its type, for `compare`. */
  private constructorIndex = new Map<string, number>();
  /** Constructor name -> printed type, e.g. `'a tree`. */
  private constructorType = new Map<string, string>();
  private recordTypes: { name: string; fields: string[] }[] = [];
  /** Operators rebound by the program, which must not take the built-in fast path. */
  private userOperators = new Set<string>();
  private stdlib = new Map<string, Value>();
  private stepCount = 0;
  private maxSteps: number;
  private maxRecursionDepth: number;
  private startTime = 0;
  private maxExecutionTimeMs: number;
  /** Location of the innermost application, to place errors raised by built-ins. */
  private lastLoc: Loc = NO_LOC;
  private declaredValues: DeclaredValue[] = [];
  /** Types inferred by the static checker, when it ran. */
  private staticTypes: TypeCheckResult | undefined;
  private itemTypes: ItemTypes | undefined;

  constructor(options?: EvaluatorOptions) {
    this.maxRecursionDepth = options?.maxRecursionDepth ?? 5_000;
    this.maxSteps = options?.maxSteps ?? 50_000_000;
    this.maxExecutionTimeMs = options?.maxExecutionTimeMs ?? 10_000;
    this.env = new Environment(null, 'global');
    installStdlib(this.env, this);
    this.stdlib = new Map(this.env.bindings);
    for (const [name, type] of [['Some', "'a option"], ['None', "'a option"]]) this.constructorType.set(name, type);
    this.constructorIndex.set('None', 0).set('Some', 1);
  }

  /**
   * Runs a program. When `types` is given, the types shown for values are the
   * ones inferred statically; otherwise they are read off the runtime values.
   */
  evaluate(items: TopLevel[], types?: TypeCheckResult): {
    output: string;
    values: { name: string; type: string; value: string }[];
    memoryState: MemoryState;
    errors: { line: number; column: number; message: string }[];
  } {
    this.output = [];
    this.declaredValues = [];
    this.callStack = [];
    this.stepCount = 0;
    this.startTime = Date.now();
    this.staticTypes = types;

    const errors: { line: number; column: number; message: string }[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      try {
        this.callStack.length = 0;
        this.itemTypes = types?.items[index];
        this.env = this.evalItem(item, this.env, true);
      } catch (e: unknown) {
        errors.push(this.describeError(e));
        break;
      }
    }

    // Values are displayed in their final state, so mutations to refs show up.
    const values = this.declaredValues.map(({ name, type, text, value, staticType }) => (
      value
        ? { name, type: staticType ?? this.inferType(value), value: displayValue(value) }
        : { name, type, value: text }
    ));

    return { output: this.output.join(''), values, memoryState: this.getMemoryState(), errors };
  }

  private describeError(e: unknown): { line: number; column: number; message: string } {
    if (e instanceof OCamlError) {
      const located = e.line > 0 ? e : this.lastLoc;
      return { line: located.line, column: located.column, message: `${e.kind}: ${e.message}` };
    }
    if (e instanceof RangeError) {
      return {
        line: this.lastLoc.line, column: this.lastLoc.column,
        message: 'Stack overflow: the recursion is too deep (is a base case missing?)',
      };
    }
    return { line: 0, column: 0, message: `Error: ${e instanceof Error ? e.message : String(e)}` };
  }

  // ── Runtime services used by the standard library ───────────────────────
  print(text: string): void {
    this.output.push(text);
  }

  raise(name: string, arg?: Value): never {
    throw new OCamlException({ tag: 'constructor', name, value: arg }, this.lastLoc);
  }

  fail(message: string): never {
    throw new RuntimeError(message, this.lastLoc);
  }

  allocRef(value: Value): VRef {
    const ref: VRef = { tag: 'ref', value, id: this.nextHeapId++ };
    this.heap.push(ref);
    return ref;
  }

  allocArray(elements: Value[]): VArray {
    const array: VArray = { tag: 'array', elements, id: this.nextHeapId++ };
    this.heap.push(array);
    return array;
  }

  allocHashtbl(): VHashtbl {
    const table: VHashtbl = { tag: 'hashtbl', table: new Map(), id: this.nextHeapId++ };
    this.heap.push(table);
    return table;
  }

  display(value: Value): string {
    return displayValue(value);
  }

  /** Applies a function value to arguments, from the standard library or the evaluator. */
  apply(func: Value, ...args: Value[]): Value {
    let result = func;
    for (const arg of args) result = this.applyOne(result, arg, this.lastLoc);
    return result;
  }

  // ── Structure items ─────────────────────────────────────────────────────
  /**
   * Evaluates one item of a structure and returns the environment for the
   * items that follow. Rebinding a name opens a new scope instead of
   * overwriting it, so closures keep seeing the definition they captured:
   *
   *   let x = 5   let f () = x   let x = 6   (* f () is still 5 *)
   */
  private evalItem(item: TopLevel, env: Environment, topLevel: boolean): Environment {
    switch (item.kind) {
      case 'def': {
        const names = item.bindings.flatMap((b) => this.patternVars(b.pattern));
        const target = names.some((name) => env.bindings.has(name)) ? env.extend(env.name) : env;
        this.bindAll(item.rec, item.bindings, env, target);
        if (topLevel) {
          const types = this.itemTypes?.kind === 'values' ? this.itemTypes.types : undefined;
          for (const name of names) {
            const shown = isLetter(name.charCodeAt(0)) ? name : `( ${name} )`;
            this.declaredValues.push({
              name: shown, type: '', text: '', value: target.get(name), staticType: types?.get(name),
            });
          }
        }
        return target;
      }
      case 'typedecl':
        for (const def of item.decls) {
          this.registerType(def);
          if (topLevel) this.declaredValues.push({ name: def.name, type: 'type', text: typeDefToString(def) });
        }
        return env;
      case 'exceptiondecl': {
        this.constructorType.set(item.name, 'exn');
        if (topLevel) {
          const arg = item.arg ? ` of ${typeToString(item.arg)}` : '';
          this.declaredValues.push({ name: item.name, type: 'exception', text: `exception ${item.name}${arg}` });
        }
        return env;
      }
      case 'open': {
        const opened = env.extend(env.name);
        this.openModule(item.module, env, opened, item.loc);
        return opened;
      }
      case 'module': {
        let moduleEnv = env.extend(item.name);
        for (const inner of item.items) moduleEnv = this.evalItem(inner, moduleEnv, false);
        // Export the module's bindings under their qualified names.
        const scopes: Environment[] = [];
        for (let scope = moduleEnv; scope !== env; scope = scope.parent!) scopes.push(scope);
        for (const scope of scopes.reverse()) {
          for (const [name, value] of scope.bindings) env.set(`${item.name}.${name}`, value);
        }
        if (topLevel) this.declaredValues.push({ name: item.name, type: 'type', text: `module ${item.name}` });
        return env;
      }
      case 'modulealias':
        this.openModule(item.target, env, env, item.loc, `${item.name}.`);
        return env;
      case 'moduletype':
        return env;
      default: {
        const result = this.eval(item, env);
        if (topLevel && result.tag !== 'unit') {
          const staticType = this.itemTypes?.kind === 'expr' ? this.itemTypes.type : undefined;
          this.declaredValues.push({ name: '-', type: '', text: '', value: result, staticType });
        }
        return env;
      }
    }
  }

  private registerType(def: TypeDef): void {
    this.typeDefs = this.typeDefs.filter((d) => d.name !== def.name);
    this.typeDefs.push(def);
    if (def.body.kind === 'variant') {
      def.body.constructors.forEach((c, i) => {
        this.constructorIndex.set(c.name, i);
        this.constructorType.set(c.name, typeDefHead(def));
      });
    } else if (def.body.kind === 'record') {
      this.recordTypes.push({ name: typeDefHead(def), fields: def.body.fields.map((f) => f.name) });
    }
  }

  /** Copies every binding `Module.x` visible from `from` into `into` as `prefix + x`. */
  private openModule(module: string, from: Environment, into: Environment, loc: Loc, prefix = ''): void {
    const qualifier = module + '.';
    let found = false;
    for (const [name, value] of from.allBindings()) {
      if (name.startsWith(qualifier)) {
        into.set(prefix + name.slice(qualifier.length), value);
        found = true;
      }
    }
    if (!found) throw new RuntimeError(`Unbound module ${module}`, loc);
  }

  private patternVars(pattern: Pattern, out: string[] = []): string[] {
    switch (pattern.kind) {
      case 'pvar': out.push(pattern.name); break;
      case 'palias': this.patternVars(pattern.pattern, out); out.push(pattern.name); break;
      case 'pannot': this.patternVars(pattern.pattern, out); break;
      case 'ptuple': case 'plist': case 'parray':
        for (const p of pattern.elements) this.patternVars(p, out);
        break;
      case 'pcons': this.patternVars(pattern.head, out); this.patternVars(pattern.tail, out); break;
      case 'pconstructor': if (pattern.arg) this.patternVars(pattern.arg, out); break;
      case 'precord': for (const f of pattern.fields) this.patternVars(f.pattern, out); break;
      case 'por': this.patternVars(pattern.left, out); break;
    }
    return out;
  }

  /**
   * Evaluates `bindings` and binds their patterns in `target`. Recursive
   * bindings are evaluated in `target` itself so they can refer to each other.
   */
  private bindAll(rec: boolean, bindings: LetBinding[], scope: Environment, target: Environment): void {
    if (rec) {
      for (const b of bindings) this.bindPattern(b.pattern, this.eval(b.expr, target), target, b.loc);
      return;
    }
    if (bindings.length === 1) {
      const b = bindings[0];
      this.bindPattern(b.pattern, this.eval(b.expr, scope), target, b.loc);
      return;
    }
    const values = bindings.map((b) => this.eval(b.expr, scope));
    bindings.forEach((b, i) => this.bindPattern(b.pattern, values[i], target, b.loc));
  }

  // ── Core evaluation ─────────────────────────────────────────────────────
  /**
   * Evaluates `node` in `env`. Tail positions (branches, bodies, the last
   * expression of a sequence, calls in tail position) are handled by looping
   * instead of recursing, so tail-recursive OCaml functions run in constant
   * JavaScript stack.
   */
  private eval(node: Expr, env: Environment): Value {
    // Whether this activation already owns a call-stack frame (set by a tail call).
    let ownsFrame = false;
    let result: Value;

    loop: for (;;) {
      if (++this.stepCount > this.maxSteps) {
        throw new RuntimeError('Maximum execution steps exceeded (possible infinite loop)', node.loc);
      }
      if ((this.stepCount & 0x3fff) === 0 && Date.now() - this.startTime > this.maxExecutionTimeMs) {
        throw new RuntimeError(`Execution time limit exceeded (${this.maxExecutionTimeMs / 1000}s)`, node.loc);
      }

      switch (node.kind) {
        case 'literal':
          result = this.evalLiteral(node.type, node.value);
          break loop;

        case 'unit':
          result = UNIT;
          break loop;

        case 'var': {
          const value = env.get(node.name);
          if (value === undefined) throw new RuntimeError(`Unbound value ${node.name}`, node.loc);
          result = value;
          break loop;
        }

        case 'fun':
          result = { tag: 'fun', params: node.params, body: node.body, env, name: node.name };
          break loop;

        case 'if': {
          const cond = this.eval(node.cond, env);
          if (cond.tag !== 'bool') throw new RuntimeError('The condition of `if` must be a bool', node.cond.loc);
          if (cond.value) { node = node.then; continue; }
          if (node.else) { node = node.else; continue; }
          result = UNIT;
          break loop;
        }

        case 'sequence': {
          const last = node.exprs.length - 1;
          for (let i = 0; i < last; i++) this.eval(node.exprs[i], env);
          node = node.exprs[last];
          continue;
        }

        case 'let': {
          const inner = env.extend('let');
          this.bindAll(node.rec, node.bindings, env, inner);
          env = inner;
          node = node.body;
          continue;
        }

        case 'match': {
          const value = this.eval(node.expr, env);
          const selected = this.selectCase(node.cases, value, env);
          if (!selected) this.raiseMatchFailure(node.loc);
          env = selected.env;
          node = selected.body;
          continue;
        }

        case 'try': {
          const outcome = this.evalTry(node, env);
          if ('value' in outcome) {
            result = outcome.value;
            break loop;
          }
          env = outcome.env;
          node = outcome.body;
          continue;
        }

        case 'app': {
          // OCaml evaluates arguments right to left, then the function.
          const count = node.args.length;
          const args: Value[] = new Array(count);
          for (let i = count - 1; i >= 0; i--) args[i] = this.eval(node.args[i], env);
          let func = this.eval(node.func, env);
          this.lastLoc = node.loc;

          let next = 0;
          let tailCall = false;
          while (next < count) {
            if (func.tag !== 'fun') {
              func = this.applyOne(func, args[next++], node.loc);
              continue;
            }
            const params = func.params;
            const callEnv: Environment = func.env.extend(func.name ?? 'fun');
            let bound = 0;
            while (bound < params.length && next < count) {
              this.bindPattern(params[bound++], args[next++], callEnv, node.loc);
            }
            if (bound < params.length) {
              // Partial application.
              func = { tag: 'fun', params: params.slice(bound), body: func.body, env: callEnv, name: func.name };
            } else if (next === count) {
              // Saturated call in tail position: reuse this activation.
              this.enterFrame(func, callEnv, node.loc, ownsFrame);
              ownsFrame = true;
              env = callEnv;
              node = func.body;
              tailCall = true;
            } else {
              func = this.callBody(func, callEnv, node.loc);
            }
          }
          if (tailCall) continue;
          result = func;
          break loop;
        }

        case 'binop':
          result = this.evalBinOp(node.op, node.left, node.right, env, node.loc);
          break loop;

        case 'localopen': {
          const inner = env.extend('open');
          this.openModule(node.module, env, inner, node.loc);
          env = inner;
          node = node.body;
          continue;
        }

        case 'annot':
          node = node.expr;
          continue;

        default:
          result = this.evalOther(node, env);
          break loop;
      }
    }

    if (ownsFrame) this.callStack.pop();
    return result;
  }

  /** Runs the body of a `try`; on a caught exception, returns the handler to continue with. */
  private evalTry(node: TryNode, env: Environment): { value: Value } | { env: Environment; body: Expr } {
    const depth = this.callStack.length;
    try {
      return { value: this.eval(node.expr, env) };
    } catch (e) {
      if (!(e instanceof OCamlException)) throw e;
      this.callStack.length = depth;
      const selected = this.selectCase(node.cases, e.value, env);
      if (!selected) throw e;
      return selected;
    }
  }

  /**
   * Expressions with no tail position. They live outside `eval` so that its
   * stack frame stays small: the depth of recursion an OCaml program can reach
   * is bounded by the JavaScript stack.
   */
  private evalOther(node: OtherExpr, env: Environment): Value {
    let result: Value;
    switch (node.kind) {
    case 'unary': {
      const value = this.eval(node.expr, env);
      if (value.tag === 'int' && node.op === '-') result = { tag: 'int', value: -value.value };
      else if (value.tag === 'float') result = { tag: 'float', value: -value.value };
      else throw new RuntimeError(`Cannot negate a value of type ${this.inferType(value)}`, node.loc);
      return result;
    }

    case 'constructor':
      result = node.arg
        ? { tag: 'constructor', name: node.name, value: this.eval(node.arg, env) }
        : { tag: 'constructor', name: node.name };
      return result;

    case 'tuple': {
      const elements: Value[] = new Array(node.elements.length);
      for (let i = elements.length - 1; i >= 0; i--) elements[i] = this.eval(node.elements[i], env);
      result = { tag: 'tuple', elements };
      return result;
    }

    case 'list': {
      let list: VList = NIL;
      for (let i = node.elements.length - 1; i >= 0; i--) {
        list = { tag: 'cons', head: this.eval(node.elements[i], env), tail: list };
      }
      result = list;
      return result;
    }

    case 'cons': {
      const tail = this.eval(node.tail, env);
      const head = this.eval(node.head, env);
      if (tail.tag !== 'cons' && tail.tag !== 'nil') {
        throw new RuntimeError('The right-hand side of `::` must be a list', node.tail.loc);
      }
      result = { tag: 'cons', head, tail };
      return result;
    }

    case 'array': {
      const elements: Value[] = new Array(node.elements.length);
      for (let i = elements.length - 1; i >= 0; i--) elements[i] = this.eval(node.elements[i], env);
      result = this.allocArray(elements);
      return result;
    }

    case 'record':
      result = this.evalRecord(node.fields, node.base, env, node.loc);
      return result;

    case 'field': {
      const record = this.eval(node.expr, env);
      const value = record.tag === 'record' ? record.fields.get(node.field) : undefined;
      if (value === undefined) {
        throw new RuntimeError(
          record.tag === 'record'
            ? `This record has no field ${node.field}`
            : `Cannot read field ${node.field} of a value of type ${this.inferType(record)}`,
          node.loc,
        );
      }
      result = value;
      return result;
    }

    case 'setfield': {
      const value = this.eval(node.value, env);
      const record = this.eval(node.expr, env);
      if (record.tag !== 'record' || !record.fields.has(node.field)) {
        throw new RuntimeError(`Cannot assign field ${node.field}`, node.loc);
      }
      record.fields.set(node.field, value);
      result = UNIT;
      return result;
    }

    case 'index': {
      const index = this.eval(node.index, env);
      const target = this.eval(node.expr, env);
      this.lastLoc = node.loc;
      if (index.tag !== 'int') throw new RuntimeError('An index must be an int', node.index.loc);
      if (node.target === 'array') {
        if (target.tag !== 'array') throw new RuntimeError(`.( ) expects an array, not ${this.inferType(target)}`, node.loc);
        if (index.value < 0 || index.value >= target.elements.length) this.raiseOutOfBounds();
        result = target.elements[index.value];
      } else {
        if (target.tag !== 'string') throw new RuntimeError(`.[ ] expects a string, not ${this.inferType(target)}`, node.loc);
        if (index.value < 0 || index.value >= target.value.length) this.raiseOutOfBounds();
        result = { tag: 'char', value: target.value[index.value] };
      }
      return result;
    }

    case 'setindex': {
      const value = this.eval(node.value, env);
      const index = this.eval(node.index, env);
      const target = this.eval(node.expr, env);
      this.lastLoc = node.loc;
      if (target.tag !== 'array') throw new RuntimeError(`.( ) expects an array, not ${this.inferType(target)}`, node.loc);
      if (index.tag !== 'int') throw new RuntimeError('An index must be an int', node.index.loc);
      if (index.value < 0 || index.value >= target.elements.length) this.raiseOutOfBounds();
      target.elements[index.value] = value;
      result = UNIT;
      return result;
    }

    case 'for': {
      const start = this.eval(node.start, env);
      const end = this.eval(node.end, env);
      if (start.tag !== 'int' || end.tag !== 'int') {
        throw new RuntimeError('The bounds of a `for` loop must be ints', node.loc);
      }
      const step = node.up ? 1 : -1;
      for (let i = start.value; node.up ? i <= end.value : i >= end.value; i += step) {
        const loopEnv = env.extend('for');
        loopEnv.set(node.var, { tag: 'int', value: i });
        this.eval(node.body, loopEnv);
      }
      result = UNIT;
      return result;
    }

    case 'while': {
      for (;;) {
        const cond = this.eval(node.cond, env);
        if (cond.tag !== 'bool') throw new RuntimeError('The condition of `while` must be a bool', node.cond.loc);
        if (!cond.value) break;
        this.eval(node.body, env);
      }
      result = UNIT;
      return result;
    }

    case 'assert': {
      const cond = this.eval(node.expr, env);
      if (cond.tag !== 'bool') throw new RuntimeError('`assert` expects a bool', node.expr.loc);
      if (!cond.value) {
        this.lastLoc = node.loc;
        this.raise('Assert_failure', {
          tag: 'tuple',
          elements: [
            { tag: 'string', value: '//toplevel//' },
            { tag: 'int', value: node.loc.line },
            { tag: 'int', value: node.loc.column - 1 },
          ],
        });
      }
      result = UNIT;
      return result;
    }
    }
  }

  private evalLiteral(type: string, value: number | string | boolean): Value {
    switch (type) {
      case 'int': return { tag: 'int', value: value as number };
      case 'float': return { tag: 'float', value: value as number };
      case 'string': return { tag: 'string', value: value as string };
      case 'char': return { tag: 'char', value: value as string };
      default: return value ? TRUE : FALSE;
    }
  }

  // ── Calls ───────────────────────────────────────────────────────────────
  private enterFrame(func: VFun, env: Environment, loc: Loc, replaceTop: boolean): void {
    const frame: Frame = { name: func.name ?? 'fun', loc, env };
    if (replaceTop) {
      this.callStack[this.callStack.length - 1] = frame;
      return;
    }
    if (this.callStack.length >= this.maxRecursionDepth) {
      throw new RuntimeError(
        `Stack overflow: maximum recursion depth exceeded (${this.maxRecursionDepth})`, loc,
      );
    }
    this.callStack.push(frame);
  }

  /** Runs a saturated closure whose parameters are already bound in `env`. */
  private callBody(func: VFun, env: Environment, loc: Loc): Value {
    this.enterFrame(func, env, loc, false);
    const result = this.eval(func.body, env);
    this.callStack.pop();
    return result;
  }

  private applyOne(func: Value, arg: Value, loc: Loc): Value {
    switch (func.tag) {
      case 'fun': {
        const env = func.env.extend(func.name ?? 'fun');
        this.bindPattern(func.params[0], arg, env, loc);
        if (func.params.length > 1) {
          return { tag: 'fun', params: func.params.slice(1), body: func.body, env, name: func.name };
        }
        return this.callBody(func, env, loc);
      }
      case 'builtin': {
        if (func.applied.length + 1 >= func.arity) {
          return func.applied.length === 0 ? func.fn([arg]) : func.fn([...func.applied, arg]);
        }
        return { ...func, applied: [...func.applied, arg] };
      }
      case 'constructor':
        if (func.value === undefined) return { tag: 'constructor', name: func.name, value: arg };
        break;
    }
    throw new RuntimeError(
      `This expression has type ${this.inferType(func)}: it is not a function and cannot be applied`, loc,
    );
  }

  // ── Pattern matching ────────────────────────────────────────────────────
  private selectCase(cases: MatchCase[], value: Value, env: Environment): { env: Environment; body: Expr } | null {
    for (const c of cases) {
      const caseEnv = env.extend('match');
      if (!this.matchPattern(c.pattern, value, caseEnv)) continue;
      if (c.guard) {
        const guard = this.eval(c.guard, caseEnv);
        if (guard.tag !== 'bool') throw new RuntimeError('A `when` guard must be a bool', c.guard.loc);
        if (!guard.value) continue;
      }
      return { env: caseEnv, body: c.body };
    }
    return null;
  }

  private raiseMatchFailure(loc: Loc): never {
    this.lastLoc = loc;
    return this.raise('Match_failure', {
      tag: 'tuple',
      elements: [
        { tag: 'string', value: '//toplevel//' },
        { tag: 'int', value: loc.line },
        { tag: 'int', value: loc.column - 1 },
      ],
    });
  }

  private raiseOutOfBounds(): never {
    return this.raise('Invalid_argument', { tag: 'string', value: 'index out of bounds' });
  }

  private bindPattern(pattern: Pattern, value: Value, env: Environment, loc: Loc): void {
    // Fast path for the overwhelmingly common case.
    if (pattern.kind === 'pvar' && isLetter(pattern.name.charCodeAt(0))) {
      env.bindings.set(pattern.name, value);
      return;
    }
    if (!this.matchPattern(pattern, value, env)) this.raiseMatchFailure(loc);
  }

  private matchPattern(pattern: Pattern, value: Value, env: Environment): boolean {
    switch (pattern.kind) {
      case 'pwild':
        return true;
      case 'pvar':
        if (!isLetter(pattern.name.charCodeAt(0))) this.userOperators.add(pattern.name);
        env.bindings.set(pattern.name, value);
        return true;
      case 'punit':
        return value.tag === 'unit';
      case 'pliteral':
        return value.tag === pattern.type && (value as { value?: unknown }).value === pattern.value;
      case 'prange':
        return value.tag === 'char' && value.value >= pattern.low && value.value <= pattern.high;
      case 'ptuple':
        if (value.tag !== 'tuple' || value.elements.length !== pattern.elements.length) return false;
        for (let i = 0; i < pattern.elements.length; i++) {
          if (!this.matchPattern(pattern.elements[i], value.elements[i], env)) return false;
        }
        return true;
      case 'plist': {
        let cell: Value = value;
        for (const element of pattern.elements) {
          if (cell.tag !== 'cons' || !this.matchPattern(element, cell.head, env)) return false;
          cell = cell.tail;
        }
        return cell.tag === 'nil';
      }
      case 'parray':
        if (value.tag !== 'array' || value.elements.length !== pattern.elements.length) return false;
        return pattern.elements.every((p, i) => this.matchPattern(p, value.elements[i], env));
      case 'pcons':
        return value.tag === 'cons'
          && this.matchPattern(pattern.head, value.head, env)
          && this.matchPattern(pattern.tail, value.tail, env);
      case 'pconstructor':
        if (value.tag !== 'constructor' || value.name !== pattern.name) return false;
        if (!pattern.arg) return true;
        return value.value !== undefined && this.matchPattern(pattern.arg, value.value, env);
      case 'precord':
        if (value.tag !== 'record') return false;
        for (const field of pattern.fields) {
          const fieldValue = value.fields.get(field.name);
          if (fieldValue === undefined || !this.matchPattern(field.pattern, fieldValue, env)) return false;
        }
        return true;
      case 'por':
        return this.matchPattern(pattern.left, value, env) || this.matchPattern(pattern.right, value, env);
      case 'palias':
        if (!this.matchPattern(pattern.pattern, value, env)) return false;
        env.bindings.set(pattern.name, value);
        return true;
      case 'pannot':
        return this.matchPattern(pattern.pattern, value, env);
    }
  }

  // ── Operators ───────────────────────────────────────────────────────────
  private evalBinOp(op: string, leftNode: Expr, rightNode: Expr, env: Environment, loc: Loc): Value {
    // The boolean operators are lazy in their second operand.
    if (op === '&&' || op === '||') {
      const left = this.eval(leftNode, env);
      if (left.tag !== 'bool') throw new RuntimeError(`The operands of ${op} must be bools`, leftNode.loc);
      if (left.value === (op === '||')) return left;
      const right = this.eval(rightNode, env);
      if (right.tag !== 'bool') throw new RuntimeError(`The operands of ${op} must be bools`, rightNode.loc);
      return right;
    }

    const right = this.eval(rightNode, env);
    const left = this.eval(leftNode, env);
    this.lastLoc = loc;

    if (!this.userOperators.has(op)) {
      const result = this.primitive(op, left, right);
      if (result !== undefined) return result;
    }
    const func = env.get(op);
    if (func === undefined) throw new RuntimeError(`Unbound value (${op})`, loc);
    return this.applyOne(this.applyOne(func, left, loc), right, loc);
  }

  /**
   * The built-in meaning of a binary operator, or `undefined` when `op` is not
   * a primitive. Also backs the operator sections `( + )` in the standard library.
   */
  primitive(op: string, a: Value, b: Value): Value | undefined {
    switch (op) {
      case '+': case '-': case '*': case '/': case 'mod':
      case 'land': case 'lor': case 'lxor': case 'lsl': case 'lsr': case 'asr': {
        if (a.tag !== 'int' || b.tag !== 'int') this.operandError(op, 'int', a, b);
        const x = a.value;
        const y = b.value;
        switch (op) {
          case '+': return { tag: 'int', value: x + y };
          case '-': return { tag: 'int', value: x - y };
          case '*': return { tag: 'int', value: x * y };
          case '/':
            if (y === 0) this.raise('Division_by_zero');
            return { tag: 'int', value: Math.trunc(x / y) };
          case 'mod':
            if (y === 0) this.raise('Division_by_zero');
            return { tag: 'int', value: x % y };
          default: return { tag: 'int', value: bitwise(op, x, y) };
        }
      }
      case '+.': case '-.': case '*.': case '/.': case '**': {
        if (a.tag !== 'float' || b.tag !== 'float') this.operandError(op, 'float', a, b);
        const x = a.value;
        const y = b.value;
        switch (op) {
          case '+.': return { tag: 'float', value: x + y };
          case '-.': return { tag: 'float', value: x - y };
          case '*.': return { tag: 'float', value: x * y };
          case '/.': return { tag: 'float', value: x / y };
          default: return { tag: 'float', value: Math.pow(x, y) };
        }
      }
      case '^':
        if (a.tag !== 'string' || b.tag !== 'string') this.operandError(op, 'string', a, b);
        return { tag: 'string', value: a.value + b.value };
      case '@': {
        if ((a.tag !== 'cons' && a.tag !== 'nil') || (b.tag !== 'cons' && b.tag !== 'nil')) {
          this.operandError(op, 'list', a, b);
        }
        if (a.tag === 'nil') return b;
        const items: Value[] = [];
        for (let cell: VList = a; cell.tag === 'cons'; cell = cell.tail) items.push(cell.head);
        return listFromArray(items, b);
      }
      case '=': return this.compare(a, b, true) === 0 ? TRUE : FALSE;
      case '<>': return this.compare(a, b, true) !== 0 ? TRUE : FALSE;
      case '<': return this.compare(a, b) < 0 ? TRUE : FALSE;
      case '>': return this.compare(a, b) > 0 ? TRUE : FALSE;
      case '<=': return this.compare(a, b) <= 0 ? TRUE : FALSE;
      case '>=': return this.compare(a, b) >= 0 ? TRUE : FALSE;
      case '==': return physicallyEqual(a, b) ? TRUE : FALSE;
      case '!=': return physicallyEqual(a, b) ? FALSE : TRUE;
      case ':=':
        if (a.tag !== 'ref') throw new RuntimeError(`The left-hand side of := must be a reference, not ${this.inferType(a)}`, this.lastLoc);
        a.value = b;
        return UNIT;
      default:
        return undefined;
    }
  }

  private operandError(op: string, expected: string, a: Value, b: Value): never {
    const culprit = this.inferType(a).endsWith(expected) ? b : a;
    throw new RuntimeError(
      `Type error: ${op} expects operands of type ${expected}, but one has type ${this.inferType(culprit)}`,
      this.lastLoc,
    );
  }

  /**
   * OCaml's polymorphic `compare`. With `equality`, NaN is unequal to itself
   * (the semantics of `=`); otherwise NaN sorts below every other float.
   */
  compare(a: Value, b: Value, equality = false): number {
    // Iterate along list tails so long lists do not overflow the stack.
    for (;;) {
      if (a.tag === 'cons' && b.tag === 'cons') {
        const c = this.compare(a.head, b.head, equality);
        if (c !== 0) return c;
        a = a.tail;
        b = b.tail;
        continue;
      }
      break;
    }
    if (a.tag === 'nil' || b.tag === 'nil') {
      if (a.tag === b.tag) return 0;
      return a.tag === 'nil' ? -1 : 1;
    }
    if (a.tag !== b.tag) {
      throw new RuntimeError(
        `Type error: cannot compare a value of type ${this.inferType(a)} with a value of type ${this.inferType(b)}`,
        this.lastLoc,
      );
    }
    switch (a.tag) {
      case 'int':
        return Math.sign(a.value - (b as typeof a).value);
      case 'float': {
        const x = a.value;
        const y = (b as typeof a).value;
        if (x === y) return 0;
        if (Number.isNaN(x) || Number.isNaN(y)) {
          if (equality) return 1;
          return Number.isNaN(x) ? (Number.isNaN(y) ? 0 : -1) : 1;
        }
        return x < y ? -1 : 1;
      }
      case 'string': case 'char': {
        const y = (b as typeof a).value;
        return a.value === y ? 0 : a.value < y ? -1 : 1;
      }
      case 'bool':
        return Number(a.value) - Number((b as typeof a).value);
      case 'unit':
        return 0;
      case 'tuple': {
        const other = (b as typeof a).elements;
        for (let i = 0; i < a.elements.length; i++) {
          const c = this.compare(a.elements[i], other[i], equality);
          if (c !== 0) return c;
        }
        return 0;
      }
      case 'array': {
        const other = (b as typeof a).elements;
        if (a.elements.length !== other.length) return a.elements.length < other.length ? -1 : 1;
        for (let i = 0; i < a.elements.length; i++) {
          const c = this.compare(a.elements[i], other[i], equality);
          if (c !== 0) return c;
        }
        return 0;
      }
      case 'ref':
        return this.compare(a.value, (b as typeof a).value, equality);
      case 'record': {
        const other = (b as typeof a).fields;
        for (const [name, value] of a.fields) {
          const c = this.compare(value, other.get(name) ?? UNIT, equality);
          if (c !== 0) return c;
        }
        return 0;
      }
      case 'constructor': {
        const other = b as typeof a;
        // Constant constructors sort before those carrying an argument.
        if ((a.value === undefined) !== (other.value === undefined)) return a.value === undefined ? -1 : 1;
        if (a.name !== other.name) {
          const i = this.constructorIndex.get(a.name);
          const j = this.constructorIndex.get(other.name);
          if (i !== undefined && j !== undefined) return i < j ? -1 : 1;
          return a.name < other.name ? -1 : 1;
        }
        return a.value === undefined ? 0 : this.compare(a.value, other.value!, equality);
      }
      case 'fun': case 'builtin':
        return this.raise('Invalid_argument', { tag: 'string', value: 'compare: functional value' });
      default:
        return a === b ? 0 : 1;
    }
  }

  // ── Records ─────────────────────────────────────────────────────────────
  private evalRecord(
    fields: { name: string; value: Expr }[], baseNode: Expr | undefined, env: Environment, loc: Loc,
  ): VRecord {
    const given = new Map<string, Value>();
    for (let i = fields.length - 1; i >= 0; i--) given.set(fields[i].name, this.eval(fields[i].value, env));

    if (baseNode) {
      const base = this.eval(baseNode, env);
      if (base.tag !== 'record') throw new RuntimeError('`with` expects a record', baseNode.loc);
      const copy = new Map(base.fields);
      for (const [name, value] of given) {
        if (!copy.has(name)) throw new RuntimeError(`This record has no field ${name}`, loc);
        copy.set(name, value);
      }
      return { tag: 'record', fields: copy };
    }

    // Store the fields in declaration order, which is how OCaml prints them.
    const declared = this.recordTypeOf(given);
    if (!declared) return { tag: 'record', fields: new Map(fields.map((f) => [f.name, given.get(f.name)!])) };
    return { tag: 'record', fields: new Map(declared.fields.map((name) => [name, given.get(name)!])) };
  }

  /** The most recently declared record type with exactly these fields. */
  private recordTypeOf(fields: Map<string, Value>): { name: string; fields: string[] } | undefined {
    for (let i = this.recordTypes.length - 1; i >= 0; i--) {
      const type = this.recordTypes[i];
      if (type.fields.length === fields.size && type.fields.every((f) => fields.has(f))) return type;
    }
    return undefined;
  }

  // ── Types of runtime values ─────────────────────────────────────────────
  // Top-level values are shown with their statically inferred type. This
  // reads a type off a runtime value for what the checker does not describe:
  // heap cells, the locals of stack frames, and error messages.
  inferType(val: Value): string {
    const wrap = (v: Value) => {
      const type = this.inferType(v);
      return v.tag === 'tuple' || v.tag === 'fun' || v.tag === 'builtin' ? `(${type})` : type;
    };
    switch (val.tag) {
      case 'int': case 'float': case 'string': case 'char': case 'bool': case 'unit':
        return val.tag;
      case 'nil': return "'a list";
      case 'cons': return `${wrap(val.head)} list`;
      case 'tuple': return val.elements.map(wrap).join(' * ');
      case 'fun': return [...val.params.map(() => "'a"), "'b"].join(' -> ');
      case 'builtin': return val.name;
      case 'ref': return `${wrap(val.value)} ref`;
      case 'array': return val.elements.length === 0 ? "'a array" : `${wrap(val.elements[0])} array`;
      case 'hashtbl': return "('a, 'b) Hashtbl.t";
      case 'record': return this.recordTypeOf(val.fields)?.name ?? 'record';
      case 'constructor':
        if (val.name === 'Some' && val.value) return `${wrap(val.value)} option`;
        return this.constructorType.get(val.name) ?? 'exn';
    }
  }

  // ── Memory state ────────────────────────────────────────────────────────
  getMemoryState(): MemoryState {
    const describe = (bindings: Map<string, Value>, types?: Map<string, string>): VariableInfo[] => {
      const vars: VariableInfo[] = [];
      for (const [name, val] of bindings) {
        if (name === HIDDEN_NAME || this.stdlib.get(name) === val) continue;
        vars.push({ name, value: displayValue(val), type: types?.get(name) ?? this.inferType(val) });
      }
      return vars;
    };

    const globalVars = describe(this.env.allBindings(), this.staticTypes?.globals);
    const stack: StackFrameType[] = [];
    if (globalVars.length > 0) stack.push({ name: 'Global', variables: globalVars });

    // Frames still on the stack when execution stopped (after an error), up to 20.
    for (const frame of this.callStack.slice(-20)) {
      const variables = describe(frame.env.bindings);
      if (variables.length > 0) stack.push({ name: frame.name, variables, line: frame.loc.line });
    }

    const heap: HeapObject[] = this.heap.slice(0, MAX_HEAP_SHOWN).map((object) => ({
      id: object.id,
      type: this.inferType(object),
      value: object.tag === 'ref' ? displayValue(object.value) : displayValue(object),
      refCount: 1,
    }));

    return {
      stack,
      heap,
      environment: globalVars,
      typeDefinitions: this.typeDefs.map((def) => ({
        name: typeDefHead(def),
        definition: typeDefBodyToString(def.body),
      })),
    };
  }
}

function physicallyEqual(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a.tag !== b.tag) return false;
  switch (a.tag) {
    case 'int': case 'char': case 'bool':
      return a.value === (b as typeof a).value;
    case 'unit': case 'nil':
      return true;
    case 'constructor':
      return a.value === undefined && (b as typeof a).value === undefined && a.name === (b as typeof a).name;
    default:
      return false;
  }
}

/** Bitwise operators on OCaml's 63-bit integers. */
function bitwise(op: string, x: number, y: number): number {
  const a = BigInt(x);
  const b = BigInt(y);
  let r: bigint;
  switch (op) {
    case 'land': r = a & b; break;
    case 'lor': r = a | b; break;
    case 'lxor': r = a ^ b; break;
    case 'lsl': r = a << b; break;
    case 'lsr': r = BigInt.asUintN(63, a) >> b; break;
    default: r = a >> b;
  }
  return Number(BigInt.asIntN(63, r));
}
