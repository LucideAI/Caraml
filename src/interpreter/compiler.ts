import { FALSE, NIL, TRUE, UNIT } from './types';
import type { Expr, LetBinding, Loc, MatchCase, Pattern, TopLevel, TypeDef, Value } from './types';
import * as Op from './opcodes';
import { BINARY_OPERATORS, UNNAMED_ARGUMENT } from './bytecode';
import type {
  Code, CompiledItem, CompiledPattern, Declaration, LocalVariable, Program, StepPoint,
} from './bytecode';
import { typeDefToString, typeToString } from './format';

// ══════════════════════════════════════════════════════════════════════════════
// Compiles the AST to bytecode.
//
// Names are resolved here, once: a variable becomes a stack slot, an index in
// the closure, or the index of a top-level value. The compiler knows the exact
// height of the stack at every instruction, so a `let` costs nothing: the value
// stays where it was computed and that position is the variable.
// ══════════════════════════════════════════════════════════════════════════════

interface LocalBinding { kind: 'local'; owner: FunctionCompiler; slot: number; cell: boolean }
interface GlobalBinding { kind: 'global'; index: number }
type Binding = LocalBinding | GlobalBinding | { kind: 'constant'; value: Value };
/** Lexical scope: an immutable linked list, innermost binding first. */
interface Scope { name: string; binding: Binding; next: Scope | null }

export interface CompileOptions {
  /** Emit the points where the debugger can stop. */
  steps?: boolean;
}

const isLetter = (code: number) =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 95;

export function compileProgram(
  items: TopLevel[], stdlib: Map<string, Value>, options: CompileOptions = {},
): Program {
  return new ProgramCompiler(stdlib, options.steps ?? false).compile(items);
}

/** Compilation state shared by every function of the program. */
class ProgramCompiler {
  readonly program: Program = {
    items: [], globalCount: 0, constants: [UNIT, NIL, TRUE, FALSE], names: [], patterns: [], records: [], codes: [],
  };
  readonly stdlib: Map<string, Value>;
  readonly steps: boolean;
  private nameIndex = new Map<string, number>();
  private constantConstructors = new Map<string, number>();
  private recordTypes: string[][] = [];

  constructor(stdlib: Map<string, Value>, steps: boolean) {
    this.stdlib = stdlib;
    this.steps = steps;
  }

  compile(items: TopLevel[]): Program {
    let scope: Scope | null = null;
    for (const item of items) {
      const compiled: CompiledItem = { code: null, declarations: [], scope: [], types: [], exceptions: [] };
      const fn = new FunctionCompiler(this, null, 'toplevel', 0);
      const start = fn.code.ops.length;
      scope = this.item(item, scope, fn, compiled, true);
      if (fn.code.ops.length > start) {
        // An expression leaves its value; other items leave nothing to return.
        if (!compiled.declarations.some((d) => d.kind === 'expression')) fn.emit(Op.Const, this.constant(UNIT));
        fn.emit(Op.Return);
        compiled.code = fn.finish();
      }
      compiled.scope = globalNames(scope);
      this.program.items.push(compiled);
    }
    return this.program;
  }

  // ── Structure items ─────────────────────────────────────────────────────
  /**
   * Compiles an item and returns the scope of the items that follow. Every
   * definition gets a new index, so rebinding a name leaves the closures that
   * captured the previous definition untouched:
   *
   *   let x = 5   let f () = x   let x = 6   (* f () is still 5 *)
   */
  private item(
    item: TopLevel, scope: Scope | null, fn: FunctionCompiler, compiled: CompiledItem, topLevel: boolean,
  ): Scope | null {
    switch (item.kind) {
      case 'def': {
        const names = item.bindings.flatMap((b) => patternVariables(b.pattern));
        const indexes = new Map(names.map((name) => [name, this.program.globalCount++]));
        let after = scope;
        for (const [name, index] of indexes) after = { name, binding: { kind: 'global', index }, next: after };

        for (const b of item.bindings) {
          fn.bindingStep(b);
          fn.expression(b.expr, item.rec ? after : scope, functionName(b));
          if (b.pattern.kind === 'pvar') {
            fn.emit(Op.SetGlobal, indexes.get(b.pattern.name)!);
          } else {
            const base = fn.height - 1;
            const inner = fn.bind(b.pattern, null, b.loc);
            for (let s = inner; s; s = s.next) {
              fn.emit(Op.Local, (s.binding as LocalBinding).slot);
              fn.emit(Op.SetGlobal, indexes.get(s.name)!);
            }
            fn.popTo(base);
          }
        }
        if (topLevel) {
          for (const [name, index] of indexes) {
            const shown = isLetter(name.charCodeAt(0)) ? name : `( ${name} )`;
            compiled.declarations.push({ kind: 'value', name: shown, index, source: name });
          }
        }
        return after;
      }
      case 'typedecl':
        for (const def of item.decls) {
          this.declareType(def, compiled);
          if (topLevel) compiled.declarations.push({ kind: 'type', name: def.name, text: typeDefToString(def) });
        }
        return scope;
      case 'exceptiondecl': {
        compiled.exceptions.push(item.name);
        if (topLevel) {
          const arg = item.arg ? ` of ${typeToString(item.arg)}` : '';
          compiled.declarations.push({ kind: 'exception', name: item.name, text: `exception ${item.name}${arg}` });
        }
        return scope;
      }
      case 'open':
        return this.openModule(item.module, scope, fn, item.loc);
      case 'module': {
        let inner = scope;
        for (const child of item.items) {
          const before = compiled.declarations.length;
          inner = this.item(child, inner, fn, compiled, false);
          compiled.declarations.length = before;
        }
        // Export the bindings of the module under their qualified names.
        const exported: { name: string; binding: Binding }[] = [];
        for (let s = inner; s !== scope && s; s = s.next) exported.push(s);
        let after = scope;
        for (const { name, binding } of exported.reverse()) after = { name: `${item.name}.${name}`, binding, next: after };
        if (topLevel) compiled.declarations.push({ kind: 'type', name: item.name, text: `module ${item.name}` });
        return after;
      }
      case 'modulealias':
        return this.openModule(item.target, scope, fn, item.loc, `${item.name}.`);
      case 'moduletype':
        return scope;
      default:
        fn.statement(item, scope);
        if (topLevel) compiled.declarations.push({ kind: 'expression' } satisfies Declaration);
        else fn.popTo(fn.height - 1);
        return scope;
    }
  }

  private declareType(def: TypeDef, compiled: CompiledItem): void {
    compiled.types.push(def);
    if (def.body.kind === 'record') this.recordTypes.push(def.body.fields.map((f) => f.name));
  }

  /** Adds every `Module.x` visible in `scope` to it as `prefix + x`. */
  openModule(module: string, scope: Scope | null, fn: FunctionCompiler, loc: Loc, prefix = ''): Scope | null {
    const qualifier = `${module}.`;
    const found = new Map<string, Binding>();
    for (let s = scope; s; s = s.next) {
      const name = s.name.startsWith(qualifier) ? s.name.slice(qualifier.length) : null;
      if (name !== null && !found.has(name)) found.set(name, s.binding);
    }
    for (const [qualified, value] of this.stdlib) {
      const name = qualified.startsWith(qualifier) ? qualified.slice(qualifier.length) : null;
      if (name !== null && !found.has(name)) found.set(name, { kind: 'constant', value });
    }
    if (found.size === 0) fn.fail(`Unbound module ${module}`, loc);
    let result = scope;
    for (const [name, binding] of found) result = { name: prefix + name, binding, next: result };
    return result;
  }

  // ── Constant pools ──────────────────────────────────────────────────────
  constant(value: Value): number {
    const { constants } = this.program;
    // The first entries are the shared (), [], true and false.
    for (let i = 0; i < 4; i++) if (constants[i] === value) return i;
    return constants.push(value) - 1;
  }

  /** Constant constructors are shared, which makes them physically equal. */
  constantConstructor(name: string): number {
    let index = this.constantConstructors.get(name);
    if (index === undefined) {
      index = this.constant({ tag: 'constructor', name });
      this.constantConstructors.set(name, index);
    }
    return index;
  }

  name(name: string): number {
    let index = this.nameIndex.get(name);
    if (index === undefined) {
      index = this.program.names.push(name) - 1;
      this.nameIndex.set(name, index);
    }
    return index;
  }

  /** The field order of the most recent record type with exactly these fields. */
  declaredFields(fields: string[]): string[] {
    for (let i = this.recordTypes.length - 1; i >= 0; i--) {
      const type = this.recordTypes[i];
      if (type.length === fields.length && type.every((f) => fields.includes(f))) return type;
    }
    return fields;
  }
}

/** Compiles one function. `height` is the number of values above the frame's base. */
class FunctionCompiler {
  readonly code: Code;
  height: number;
  private readonly shared: ProgramCompiler;
  private readonly parent: FunctionCompiler | null;
  private readonly captured = new Map<LocalBinding, number>();
  private readonly openVariables: LocalVariable[] = [];
  /** Set right after a function's entry step, which replaces the first step of its body. */
  private skipStep = false;

  constructor(shared: ProgramCompiler, parent: FunctionCompiler | null, name: string, arity: number) {
    this.shared = shared;
    this.parent = parent;
    this.height = arity;
    this.code = { name, arity, ops: [], captures: [], spans: [], variables: [], steps: [] };
  }

  // ── Emission ────────────────────────────────────────────────────────────
  emit(op: number, ...operands: number[]): void {
    this.code.ops.push(op, ...operands);
    this.height += stackEffect(op, operands[0]);
  }

  /** Emits an instruction that can fail or call, remembering its place in the source. */
  private emitAt(loc: Loc, op: number, ...operands: number[]): void {
    this.code.spans.push({ address: this.code.ops.length, loc });
    this.emit(op, ...operands);
  }

  /** Emits a jump whose address is filled in later by `land`; returns its position. */
  private jump(op: number, ...operands: number[]): number {
    this.emit(op, ...operands, -1);
    return this.code.ops.length - 1;
  }

  private land(...jumps: number[]): void {
    for (const position of jumps) this.code.ops[position] = this.code.ops.length;
  }

  step(kind: StepPoint['kind'], loc: Loc): void {
    if (!this.shared.steps) return;
    if (this.skipStep) {
      this.skipStep = false;
      return;
    }
    this.emit(Op.Step, this.code.steps.push({ kind, loc }) - 1);
  }

  bindingStep(b: LetBinding): void {
    if (!hasOwnSteps(b.expr)) this.step('expression', bindingHeader(b));
  }

  fail(message: string, loc: Loc): void {
    this.emitAt(loc, Op.Fail, this.shared.name(message));
  }

  /** Discards the values above `height`, and the variables they held. */
  popTo(height: number): void {
    const count = this.height - height;
    if (count > 0) this.emit(Op.Pop, count);
    this.closeVariables(height);
  }

  finish(): Code {
    this.closeVariables(0);
    return this.code;
  }

  // ── Variables ───────────────────────────────────────────────────────────
  private declare(name: string, slot: number, scope: Scope | null, cell = false): Scope {
    const variable: LocalVariable = { name, slot, cell, start: this.code.ops.length, end: Infinity };
    this.code.variables.push(variable);
    this.openVariables.push(variable);
    return { name, binding: { kind: 'local', owner: this, slot, cell }, next: scope };
  }

  private closeVariables(height: number): void {
    while (this.openVariables.length > 0 && this.openVariables[this.openVariables.length - 1].slot >= height) {
      this.openVariables.pop()!.end = this.code.ops.length;
    }
  }

  private lookup(name: string, scope: Scope | null): Binding | undefined {
    for (let s = scope; s; s = s.next) if (s.name === name) return s.binding;
    const value = this.shared.stdlib.get(name);
    return value && { kind: 'constant', value };
  }

  /** The index, in this function's closure, of a variable of an enclosing function. */
  private capture(binding: LocalBinding, name: string): number {
    let index = this.captured.get(binding);
    if (index === undefined) {
      const local = binding.owner === this.parent;
      const source = local ? binding.slot : this.parent!.capture(binding, name);
      index = this.code.captures.push({ name, local, index: source, cell: binding.cell }) - 1;
      this.captured.set(binding, index);
    }
    return index;
  }

  private variable(name: string, scope: Scope | null, loc: Loc): void {
    const binding = this.lookup(name, scope);
    if (!binding) {
      this.fail(`Unbound value ${name}`, loc);
      return;
    }
    switch (binding.kind) {
      case 'constant':
        this.emit(Op.Const, this.shared.constant(binding.value));
        return;
      case 'global':
        this.emitAt(loc, Op.Global, binding.index);
        return;
      case 'local':
        if (binding.owner === this) {
          if (binding.cell) this.emitAt(loc, Op.LocalCell, binding.slot);
          else this.emit(Op.Local, binding.slot);
        } else {
          const index = this.capture(binding, name);
          if (binding.cell) this.emitAt(loc, Op.CapturedCell, index);
          else this.emit(Op.Captured, index);
        }
    }
  }

  /** Whether `name` still designates the function of the standard library. */
  private isBuiltin(name: string, scope: Scope | null): boolean {
    return this.lookup(name, scope)?.kind === 'constant';
  }

  // ── Patterns ────────────────────────────────────────────────────────────
  /** Pushes the variables of `pattern`, matched against the value on top. */
  bind(pattern: Pattern, scope: Scope | null, loc: Loc): Scope | null {
    if (pattern.kind === 'pvar') return this.declare(pattern.name, this.height - 1, scope);
    if (pattern.kind === 'pannot') return this.bind(pattern.pattern, scope, loc);
    if (pattern.kind === 'pwild' || pattern.kind === 'punit') return scope;
    const compiled = compilePattern(pattern);
    const base = this.height;
    this.emitAt(loc, Op.Bind, this.shared.program.patterns.push(compiled) - 1);
    return this.declareAll(compiled.names, base, scope);
  }

  private declareAll(names: string[], base: number, scope: Scope | null): Scope | null {
    this.height = base + names.length;
    let inner = scope;
    names.forEach((name, i) => { inner = this.declare(name, base + i, inner); });
    return inner;
  }

  // ── Expressions ─────────────────────────────────────────────────────────
  /**
   * Compiles an expression the program goes through as one of its steps: the
   * body of a function, a branch, an element of a sequence.
   */
  statement(node: Expr, scope: Scope | null, tail = false): void {
    // The other kinds mark their own steps.
    if (!hasOwnSteps(node)) this.step('expression', header(node));
    if (tail) this.tail(node, scope);
    else this.expression(node, scope);
  }

  /** Compiles `node` in tail position: the function returns its value. */
  private tail(node: Expr, scope: Scope | null): void {
    switch (node.kind) {
      case 'if': case 'match': case 'let': case 'sequence': case 'try': case 'localopen': case 'annot':
        this.control(node, scope, true);
        return;
      default:
        if (this.application(node, scope, true)) return;
        this.expression(node, scope);
        this.leave(node);
    }
  }

  private leave(node: Expr): void {
    if (this.parent) this.step('return', header(node));
    this.emit(Op.Return);
  }

  /** Compiles function calls, including `x |> f` and `f @@ x`; returns false for anything else. */
  private application(node: Expr, scope: Scope | null, tail: boolean): boolean {
    let func: Expr;
    let args: Expr[];
    if (node.kind === 'app') {
      func = node.func;
      args = node.args;
    } else if (node.kind === 'binop') {
      if (node.op === '&&' || node.op === '||') return false;
      if (!this.isBuiltin(node.op, scope)) {
        func = { kind: 'var', name: node.op, loc: node.loc };
        args = [node.left, node.right];
      } else if (node.op === '|>') {
        func = node.right;
        args = [node.left];
      } else if (node.op === '@@') {
        func = node.left;
        args = [node.right];
      } else {
        return false;
      }
    } else {
      return false;
    }

    if (func.kind === 'var' && func.name === '!' && args.length === 1 && this.isBuiltin('!', scope)) {
      this.expression(args[0], scope);
      this.emitAt(node.loc, Op.Deref);
      if (tail) this.leave(node);
      return true;
    }

    // OCaml evaluates the arguments right to left, then the function.
    for (let i = args.length - 1; i >= 0; i--) this.expression(args[i], scope);
    this.expression(func, scope);
    this.emitAt(node.loc, tail ? Op.TailCall : Op.Call, args.length);
    // A call that could not reuse the frame, such as a built-in, continues here.
    if (tail) this.leave(node);
    return true;
  }

  /** Compiles an expression that has sub-expressions in tail position. */
  private control(node: Expr, scope: Scope | null, tail: boolean): void {
    const branch = (body: Expr, inner: Scope | null) => this.statement(body, inner, tail);
    switch (node.kind) {
      case 'if': {
        this.step('expression', header(node));
        this.expression(node.cond, scope);
        this.code.spans.push({ address: this.code.ops.length, loc: node.cond.loc });
        const toElse = this.jump(Op.JumpIfFalse);
        const height = this.height;
        branch(node.then, scope);
        const toEnd = tail ? -1 : this.jump(Op.Jump);
        this.land(toElse);
        this.height = height;
        if (node.else) {
          branch(node.else, scope);
        } else {
          this.emit(Op.Const, this.shared.constant(UNIT));
          if (tail) this.leave(node);
        }
        if (!tail) this.land(toEnd);
        this.height = height + 1;
        return;
      }

      case 'sequence': {
        const last = node.exprs.length - 1;
        for (let i = 0; i < last; i++) {
          this.statement(node.exprs[i], scope);
          this.popTo(this.height - 1);
        }
        branch(node.exprs[last], scope);
        return;
      }

      case 'let': {
        const base = this.height;
        const inner = this.bindings(node.rec, node.bindings, scope);
        branch(node.body, inner);
        this.slide(base, tail);
        return;
      }

      case 'match': {
        this.step('expression', header(node));
        const base = this.height;
        this.expression(node.expr, scope);
        this.cases(node.cases, scope, tail, base, () => this.emitAt(node.loc, Op.MatchFailure));
        return;
      }

      case 'try': {
        const base = this.height;
        const toHandler = this.jump(Op.PushHandler);
        this.statement(node.expr, scope);
        this.emit(Op.PopHandler);
        let toEnd = -1;
        if (tail) this.leave(node.expr);
        else toEnd = this.jump(Op.Jump);
        this.land(toHandler);
        // The machine restores the stack and pushes the exception.
        this.height = base + 1;
        this.cases(node.cases, scope, tail, base, () => this.emitAt(node.loc, Op.Reraise));
        if (!tail) this.land(toEnd);
        return;
      }

      case 'localopen':
        branch(node.body, this.shared.openModule(node.module, scope, this, node.loc));
        return;

      case 'annot':
        branch(node.expr, scope);
        return;

      default:
        throw new Error(`${node.kind} has no tail position`);
    }
  }

  /** Leaves only the result above `base`; in tail position the frame is already gone. */
  private slide(base: number, tail: boolean): void {
    const under = this.height - 1 - base;
    if (!tail && under > 0) this.emit(Op.Slide, under);
    this.height = base + 1;
    this.closeVariables(base);
  }

  /**
   * Compiles the cases tried in order against the value on top, which sits at
   * `base`. `otherwise` handles a value that no case matches.
   */
  private cases(
    cases: MatchCase[], scope: Scope | null, tail: boolean, base: number, otherwise: () => void,
  ): void {
    const ends: number[] = [];
    let exhaustive = false;
    for (const c of cases) {
      this.height = base + 1;
      const compiled = compilePattern(c.pattern);
      const always = compiled.pattern.kind === 'any' || compiled.pattern.kind === 'var';
      let inner = scope;
      let next = -1;
      if (always) {
        // The variable, if any, is the matched value itself.
        if (compiled.names.length > 0) inner = this.declare(compiled.names[0], base, scope);
      } else {
        next = this.jump(Op.Match, this.shared.program.patterns.push(compiled) - 1);
        inner = this.declareAll(compiled.names, base + 1, scope);
      }
      const height = this.height;
      let rejected = -1;
      if (c.guard) {
        this.expression(c.guard, inner);
        this.code.spans.push({ address: this.code.ops.length, loc: c.guard.loc });
        rejected = this.jump(Op.JumpIfFalse);
      }
      this.statement(c.body, inner, tail);
      this.slide(base, tail);
      if (!tail) ends.push(this.jump(Op.Jump));
      if (c.guard) {
        this.land(rejected);
        this.height = height;
        this.popTo(base + 1);
      } else if (always) {
        exhaustive = true;
      }
      if (next >= 0) this.land(next);
      if (exhaustive) break;
    }
    if (!exhaustive) otherwise();
    this.land(...ends);
    this.height = base + 1;
  }

  /** Compiles the definitions of a `let` and returns the scope of its body. */
  private bindings(rec: boolean, bindings: LetBinding[], scope: Scope | null): Scope | null {
    if (rec) {
      let inner = scope;
      const slots: number[] = [];
      for (const b of bindings) {
        const [name] = patternVariables(b.pattern);
        this.emit(Op.NewCell);
        slots.push(this.height - 1);
        if (name) inner = this.declare(name, this.height - 1, inner, true);
      }
      bindings.forEach((b, i) => {
        this.bindingStep(b);
        this.expression(b.expr, inner, functionName(b));
        this.emit(Op.SetCell, slots[i]);
      });
      return inner;
    }

    const base = this.height;
    let inner = scope;
    for (const b of bindings) {
      this.bindingStep(b);
      this.expression(b.expr, scope, functionName(b));
      if (bindings.length === 1) return this.bind(b.pattern, scope, b.loc);
    }
    // `let p = a and q = b`: every value is computed before any name is bound.
    bindings.forEach((b, i) => {
      if (b.pattern.kind === 'pvar') {
        inner = this.declare(b.pattern.name, base + i, inner);
      } else {
        this.emit(Op.Local, base + i);
        inner = this.bind(b.pattern, inner, b.loc);
      }
    });
    return inner;
  }

  /** Compiles `node` so that it pushes exactly one value. */
  expression(node: Expr, scope: Scope | null, name?: string): void {
    const { shared } = this;
    switch (node.kind) {
      case 'if': case 'match': case 'let': case 'sequence': case 'try': case 'localopen': case 'annot':
        this.control(node, scope, false);
        return;

      case 'literal':
        this.emit(Op.Const, shared.constant(literal(node.type, node.value)));
        return;

      case 'unit':
        this.emit(Op.Const, shared.constant(UNIT));
        return;

      case 'var':
        this.variable(node.name, scope, node.loc);
        return;

      case 'fun': {
        const fn = new FunctionCompiler(shared, this, node.name ?? name ?? 'fun', node.params.length);
        const code = fn.functionBody(node.params, node.body, scope);
        this.emit(Op.Closure, shared.program.codes.push(code) - 1);
        return;
      }

      case 'app':
        this.application(node, scope, false);
        return;

      case 'binop': {
        if (node.op === '&&' || node.op === '||') {
          this.expression(node.left, scope);
          this.code.spans.push({ address: this.code.ops.length, loc: node.left.loc });
          const short = this.jump(node.op === '&&' ? Op.JumpIfFalseKeep : Op.JumpIfTrueKeep);
          this.expression(node.right, scope);
          this.land(short);
          return;
        }
        if (this.application(node, scope, false)) return;
        this.expression(node.right, scope);
        this.expression(node.left, scope);
        this.emitAt(node.loc, Op.Binary, BINARY_OPERATORS.indexOf(node.op));
        return;
      }

      case 'unary':
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.Negate);
        return;

      case 'constructor':
        if (!node.arg) {
          this.emit(Op.Const, shared.constantConstructor(node.name));
          return;
        }
        this.expression(node.arg, scope);
        this.emit(Op.Constructor, shared.name(node.name));
        return;

      case 'tuple': case 'array':
        for (let i = node.elements.length - 1; i >= 0; i--) this.expression(node.elements[i], scope);
        this.emit(node.kind === 'tuple' ? Op.Tuple : Op.Array, node.elements.length);
        return;

      case 'list':
        this.emit(Op.Const, shared.constant(NIL));
        for (let i = node.elements.length - 1; i >= 0; i--) {
          this.expression(node.elements[i], scope);
          this.emitAt(node.loc, Op.Cons);
        }
        return;

      case 'cons':
        this.expression(node.tail, scope);
        this.expression(node.head, scope);
        this.emitAt(node.loc, Op.Cons);
        return;

      case 'record': {
        const base = this.height;
        for (let i = node.fields.length - 1; i >= 0; i--) this.expression(node.fields[i].value, scope);
        if (node.base) this.expression(node.base, scope);
        const given = node.fields.map((f) => f.name);
        const declared = node.base ? undefined : shared.declaredFields(given);
        this.emitAt(node.loc, Op.Record, shared.program.records.push({ given, declared }) - 1);
        this.height = base + 1;
        return;
      }

      case 'field':
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.Field, shared.name(node.field));
        return;

      case 'setfield':
        this.expression(node.value, scope);
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.SetField, shared.name(node.field));
        return;

      case 'index':
        this.expression(node.index, scope);
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.Index, node.target === 'array' ? 0 : 1);
        return;

      case 'setindex':
        this.expression(node.value, scope);
        this.expression(node.index, scope);
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.SetIndex);
        return;

      case 'for': {
        // The counter and its bound live on the stack during the loop.
        this.step('expression', { ...node.loc, endLine: node.end.loc.endLine, endColumn: node.end.loc.endColumn });
        const base = this.height;
        this.expression(node.start, scope);
        this.expression(node.end, scope);
        const start = this.code.ops.length;
        this.code.spans.push({ address: start, loc: node.loc });
        const exit = this.jump(Op.ForTest, base, node.up ? 1 : 0);
        const inner = this.declare(node.var, base, scope);
        this.statement(node.body, inner);
        this.popTo(base + 2);
        this.emit(Op.ForNext, base, node.up ? 1 : -1);
        this.emitAt(node.loc, Op.Loop, start);
        this.land(exit);
        this.popTo(base);
        this.emit(Op.Const, shared.constant(UNIT));
        return;
      }

      case 'while': {
        this.skipStep = false; // the condition is a step at every iteration
        const start = this.code.ops.length;
        this.statement(node.cond, scope);
        this.code.spans.push({ address: this.code.ops.length, loc: node.cond.loc });
        const exit = this.jump(Op.JumpIfFalse);
        this.statement(node.body, scope);
        this.popTo(this.height - 1);
        this.emitAt(node.loc, Op.Loop, start);
        this.land(exit);
        this.emit(Op.Const, shared.constant(UNIT));
        return;
      }

      case 'assert':
        this.expression(node.expr, scope);
        this.emitAt(node.loc, Op.Assert);
        return;
    }
  }

  /** Compiles the parameters and body of this function. */
  private functionBody(params: Pattern[], body: Expr, scope: Scope | null): Code {
    // The caller pushes the arguments right to left: the first one is on top.
    let inner = scope;
    params.forEach((param, i) => {
      const slot = params.length - 1 - i;
      if (param.kind === 'pvar') {
        inner = this.declare(param.name, slot, inner);
      } else if (param.kind !== 'pwild' && param.kind !== 'punit') {
        this.emit(Op.Local, slot);
        inner = this.bind(param, inner, param.loc);
      }
    });
    this.step('call', firstStep(body));
    this.skipStep = this.shared.steps;
    this.statement(body, inner, true);
    return this.finish();
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────
/** How many values an instruction adds to the stack. */
function stackEffect(op: number, operand: number): number {
  switch (op) {
    case Op.Const: case Op.Local: case Op.LocalCell: case Op.Captured: case Op.CapturedCell:
    case Op.Global: case Op.NewCell: case Op.Closure: case Op.Fail:
      return 1;
    case Op.SetGlobal: case Op.SetCell: case Op.JumpIfFalse: case Op.JumpIfFalseKeep: case Op.JumpIfTrueKeep:
    case Op.Cons: case Op.SetField: case Op.Index: case Op.Binary: case Op.Return:
      return -1;
    case Op.SetIndex:
      return -2;
    case Op.Call: case Op.TailCall: case Op.Pop: case Op.Slide:
      return -operand;
    case Op.Tuple: case Op.Array:
      return 1 - operand;
    default:
      return 0;
  }
}

function literal(type: string, value: number | string | boolean): Value {
  switch (type) {
    case 'int': return { tag: 'int', value: value as number };
    case 'float': return { tag: 'float', value: value as number };
    case 'string': return { tag: 'string', value: value as string };
    case 'char': return { tag: 'char', value: value as string };
    default: return value ? TRUE : FALSE;
  }
}

/** The names bound at the top level, innermost definition winning, in order of definition. */
function globalNames(scope: Scope | null): { name: string; index: number }[] {
  const seen = new Set<string>();
  const names: { name: string; index: number }[] = [];
  for (let s = scope; s; s = s.next) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    if (s.binding.kind === 'global') names.push({ name: s.name, index: s.binding.index });
  }
  return names.reverse();
}

function patternVariables(pattern: Pattern): string[] {
  return compilePattern(pattern).names;
}

/** Compiles a pattern and lists its variables in the order they are pushed. */
function compilePattern(source: Pattern): { pattern: CompiledPattern; names: string[]; count: number } {
  const names: string[] = [];
  const position = (name: string): number => {
    const index = names.indexOf(name); // both sides of an or-pattern bind the same names
    return index >= 0 ? index : names.push(name) - 1;
  };
  const go = (p: Pattern): CompiledPattern => {
    switch (p.kind) {
      case 'pwild': case 'punit': return { kind: 'any' };
      case 'pvar': return { kind: 'var', at: position(p.name) };
      case 'pliteral': return { kind: 'literal', tag: p.type, value: p.value };
      case 'prange': return { kind: 'range', low: p.low, high: p.high };
      case 'ptuple': return { kind: 'tuple', elements: p.elements.map(go) };
      case 'parray': return { kind: 'array', elements: p.elements.map(go) };
      case 'plist': {
        const elements = p.elements.map(go);
        return elements.reduceRight<CompiledPattern>((tail, head) => ({ kind: 'cons', head, tail }), { kind: 'nil' });
      }
      case 'pcons': {
        const head = go(p.head);
        return { kind: 'cons', head, tail: go(p.tail) };
      }
      case 'pconstructor': return { kind: 'constructor', name: p.name, arg: p.arg && go(p.arg) };
      case 'precord': return { kind: 'record', fields: p.fields.map((f) => ({ name: f.name, pattern: go(f.pattern) })) };
      case 'por': {
        const left = go(p.left);
        return { kind: 'or', left, right: go(p.right) };
      }
      case 'palias': {
        const pattern = go(p.pattern);
        return { kind: 'as', pattern, at: position(p.name) };
      }
      case 'pannot': return go(p.pattern);
    }
  };
  const pattern = go(source);
  return { pattern, names, count: names.length };
}

function functionName(b: LetBinding): string | undefined {
  return b.pattern.kind === 'pvar' ? b.pattern.name : undefined;
}

// ── Steps shown by the debugger ─────────────────────────────────────────────
const endingAt = (start: Loc, end: Loc): Loc => ({ ...start, endLine: end.endLine, endColumn: end.endColumn });

/** Expressions made of smaller steps, which are marked instead of the whole. */
function hasOwnSteps(node: Expr): boolean {
  switch (node.kind) {
    case 'if': case 'match': case 'let': case 'sequence': case 'try': case 'for': case 'while':
    case 'localopen': case 'annot':
      return true;
    default:
      return false;
  }
}

/** The part of an expression worth highlighting: `match e` rather than all its cases. */
function header(node: Expr): Loc {
  switch (node.kind) {
    case 'if': return endingAt(node.loc, node.cond.loc);
    case 'match':
      // `function` is read as a match on an unnamed argument: only the keyword is the header.
      return node.expr.kind === 'var' && node.expr.name === UNNAMED_ARGUMENT
        ? { ...node.loc, endLine: node.loc.line, endColumn: node.loc.column + UNNAMED_ARGUMENT.length }
        : endingAt(node.loc, node.expr.loc);
    default: return node.loc;
  }
}

function bindingHeader(b: LetBinding): Loc {
  return endingAt(b.pattern.loc, b.expr.kind === 'fun' ? b.pattern.loc : header(b.expr));
}

/** The first step of an expression, which is where a call to its function is shown. */
function firstStep(node: Expr): Loc {
  switch (node.kind) {
    case 'let': {
      const [first] = node.bindings;
      return hasOwnSteps(first.expr) ? firstStep(first.expr) : bindingHeader(first);
    }
    case 'sequence': return firstStep(node.exprs[0]);
    case 'try': case 'annot': return firstStep(node.expr);
    case 'localopen': return firstStep(node.body);
    case 'while': return firstStep(node.cond);
    case 'for': return endingAt(node.loc, node.end.loc);
    default: return header(node);
  }
}
