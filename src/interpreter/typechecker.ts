import { OCamlError } from './types';
import type {
  Expr, TopLevel, Pattern, LetBinding, MatchCase, Loc, TypeExpr, TypeDef,
} from './types';
import {
  GENERIC, ARROW, TUPLE, TypePrinter, UnifyError,
  arrayOf, arrow, con, freshVar, generalize, instantiate, listOf, lowerLevels, prune, substitute,
  tBool, tChar, tExn, tFloat, tInt, tString, tUnit, tuple, typeToText, unify,
} from './typeRepr';
import type { TCon, TVar, Type } from './typeRepr';
import { WILD, checkMatch } from './exhaustiveness';
import type { Family, Pat } from './exhaustiveness';
import { FormatError, formatArgumentTypes } from './format';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { stdlibSignatures } from './stdlib';

// ══════════════════════════════════════════════════════════════════════════════
// Static type checker: Hindley-Milner inference with let-polymorphism, the
// value restriction, algebraic data types, records, exceptions and modules.
//
// The checker reads the AST once, top to bottom, and stops at the first error,
// as the OCaml toplevel does.
// ══════════════════════════════════════════════════════════════════════════════

export interface Diagnostic { loc: Loc; message: string }

export class TypeCheckError extends OCamlError {
  readonly loc: Loc;
  constructor(message: string, loc: Loc) {
    super(message, loc.line, loc.column, 'Error');
    this.loc = loc;
  }
}

/** What the checker knows about one structure item, for the toplevel summary. */
export type ItemTypes =
  | { kind: 'values'; types: Map<string, string> }
  | { kind: 'expr'; type: string }
  | { kind: 'other' };

export interface TypeCheckResult {
  /** The first type error, with the index of the item it is in. */
  error?: Diagnostic & { itemIndex: number };
  warnings: Diagnostic[];
  /** One entry per checked item (items after an error are missing). */
  items: ItemTypes[];
  /** Types of the top-level values, by name. */
  globals: Map<string, string>;
  /** The type of the innermost expression or binding at a position, if any. */
  typeAt(line: number, column: number): { type: string; loc: Loc } | null;
}

// ── Type definitions known to the checker ───────────────────────────────────
interface ConstructorInfo {
  name: string;
  /** The type the constructor builds, e.g. `'a option`, with quantified parameters. */
  result: Type;
  arg?: Type;
  /** All the constructors of the type, or null for the open type `exn`. */
  family: ConstructorInfo[] | null;
}

interface RecordInfo { result: TCon; fields: FieldInfo[] }
interface FieldInfo { name: string; mutable: boolean; type: Type; record: RecordInfo }

type TypeBody =
  | { kind: 'abstract' }
  | { kind: 'alias'; type: Type }
  | { kind: 'variant' }
  | { kind: 'record'; record: RecordInfo };

interface TypeInfo {
  /** Unique name of the type, used by `TCon`: `int`, `tree`, `Stack.t`. */
  key: string;
  params: TVar[];
  body: TypeBody;
}

class Scope {
  readonly values = new Map<string, Type>();
  readonly types = new Map<string, TypeInfo>();
  readonly parent: Scope | null;

  constructor(parent: Scope | null = null) {
    this.parent = parent;
  }

  value(name: string): Type | undefined {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const type = scope.values.get(name);
      if (type) return type;
    }
    return undefined;
  }

  type(name: string): TypeInfo | undefined {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const info = scope.types.get(name);
      if (info) return info;
    }
    return undefined;
  }

  /** Every visible binding of `pick`, innermost scope winning. */
  all<T>(pick: (scope: Scope) => Map<string, T>): Map<string, T> {
    const chain: Scope[] = [];
    for (let scope: Scope | null = this; scope; scope = scope.parent) chain.push(scope);
    const result = new Map<string, T>();
    for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of pick(chain[i])) result.set(k, v);
    return result;
  }
}

// ── The initial environment ─────────────────────────────────────────────────
interface Prelude {
  scope: Scope;
  constructors: Map<string, ConstructorInfo>;
}

/**
 * For each type constructor, whether each parameter is covariant: `'a list` is,
 * `'a ref` and `'a array` are not because their contents can be replaced.
 * Types not listed here are invariant in every parameter.
 */
const BUILTIN_VARIANCE: [string, boolean[]][] = [
  ['list', [true]], ['option', [true]], ['result', [true, true]], ['Lazy.t', [true]],
];

let cachedPrelude: Prelude | null = null;

/** Built-in types, exceptions and the signatures of the standard library. */
function prelude(): Prelude {
  if (cachedPrelude) return cachedPrelude;

  const scope = new Scope();
  const constructors = new Map<string, ConstructorInfo>();
  const generic = (): TVar => freshVar(GENERIC);

  const declare = (name: string, arity: number): TypeInfo => {
    const info: TypeInfo = { key: name, params: Array.from({ length: arity }, generic), body: { kind: 'abstract' } };
    scope.types.set(name, info);
    return info;
  };
  for (const name of ['int', 'float', 'string', 'char', 'bool', 'unit', 'exn', 'bytes',
    'out_channel', 'in_channel', 'formatter', 'Buffer.t']) declare(name, 0);
  for (const name of ['list', 'array', 'ref', 'Queue.t', 'Stack.t', 'Lazy.t']) declare(name, 1);
  declare('Hashtbl.t', 2);
  declare('format', 3);

  const variant = (name: string, arity: number, build: (params: TVar[]) => [string, Type?][]) => {
    const info = declare(name, arity);
    info.body = { kind: 'variant' };
    const result = con(name, ...info.params);
    const family: ConstructorInfo[] = [];
    for (const [ctor, arg] of build(info.params)) {
      const entry = { name: ctor, result, arg, family };
      family.push(entry);
      constructors.set(ctor, entry);
    }
  };
  variant('option', 1, ([a]) => [['None'], ['Some', a]]);
  variant('result', 2, ([a, b]) => [['Ok', a], ['Error', b]]);

  const position = tuple([tString, tInt, tInt]);
  const exceptions: [string, Type?][] = [
    ['Not_found'], ['Failure', tString], ['Invalid_argument', tString], ['Division_by_zero'],
    ['Exit'], ['End_of_file'], ['Stack_overflow'], ['Out_of_memory'], ['Sys_error', tString],
    ['Match_failure', position], ['Assert_failure', position], ['Empty'],
  ];
  for (const [name, arg] of exceptions) constructors.set(name, { name, result: tExn, arg, family: null });

  // The checker is not running yet, so resolve the signatures with a throwaway one.
  const resolver = new Checker({ scope, constructors });
  for (const [name, signature] of stdlibSignatures()) {
    const typeExpr = new Parser(new Lexer(signature).tokenize()).parseTypeExpr();
    scope.values.set(name, resolver.resolveSignature(typeExpr, scope));
  }

  cachedPrelude = { scope, constructors };
  return cachedPrelude;
}

// ── Exhaustiveness: families of the built-in shapes ─────────────────────────
const BOOL_FAMILY: Family = { kind: 'finite', constructors: [{ name: 'true', arity: 0 }, { name: 'false', arity: 0 }] };
const UNIT_FAMILY: Family = { kind: 'finite', constructors: [{ name: '()', arity: 0 }] };
const LIST_FAMILY: Family = { kind: 'finite', constructors: [{ name: '[]', arity: 0 }, { name: '::', arity: 2 }] };
const OPEN_FAMILY: Family = { kind: 'infinite' };

/** A value that none of the patterns in a column matches, for the warning's example. */
const sampleInt = (used: Set<string>): string => {
  let n = 0;
  while (used.has(String(n))) n++;
  return String(n);
};
const sampleOf = (candidates: string[]) => (used: Set<string>): string =>
  candidates.find((c) => !used.has(c)) ?? '_';
const INT_FAMILY: Family = { kind: 'infinite', sample: sampleInt };
const STRING_FAMILY: Family = { kind: 'infinite', sample: sampleOf(['""', '"*"']) };
const CHAR_FAMILY: Family = { kind: 'infinite', sample: sampleOf(["'a'", "'b'", "'c'", "'d'"]) };
const FLOAT_FAMILY: Family = { kind: 'infinite', sample: sampleOf(['0.', '1.']) };

const FORMAT_TYPES = { int: tInt, float: tFloat, string: tString, char: tChar, bool: tBool };

const isArrow = (type: Type): boolean => type.kind === 'con' && type.name === ARROW;

class Checker {
  private level = 0;
  private scope: Scope;
  private constructors: Map<string, ConstructorInfo>;
  /** Record types by field name; the most recent declaration is last. */
  private labels = new Map<string, FieldInfo[]>();
  private typeKeys = new Set<string>();
  private modulePath: string[] = [];
  /** Type variables named in annotations (`'a`), per structure item. */
  private annotationVars = new Map<string, Type>();
  /** Record type chosen for each record pattern, for the exhaustiveness check. */
  private patternRecords = new WeakMap<Pattern, RecordInfo>();
  /** Covariance of the parameters of each type constructor, by type key. */
  private variance = new Map<string, boolean[]>(BUILTIN_VARIANCE);

  readonly warnings: Diagnostic[] = [];
  /** The type of every expression and bound variable, for hovers. */
  readonly recorded: { loc: Loc; type: Type }[] = [];

  constructor(base: Prelude) {
    this.scope = new Scope(base.scope);
    this.constructors = new Map(base.constructors);
    for (const key of base.scope.types.keys()) this.typeKeys.add(key);
  }

  // ── Errors ────────────────────────────────────────────────────────────────
  private fail(message: string, loc: Loc): never {
    throw new TypeCheckError(message, loc);
  }

  /**
   * Unifies the type found for an expression with the type its context
   * expects, reporting a mismatch the way OCaml words it.
   */
  private expect(actual: Type, expected: Type, loc: Loc, because = '', subject = 'expression'): void {
    try {
      unify(actual, expected);
    } catch (e) {
      if (!(e instanceof UnifyError)) throw e;
      const printer = new TypePrinter();
      const found = printer.print(actual);
      const wanted = printer.print(expected);
      let message = subject === 'pattern'
        ? `This pattern matches values of type ${found} but a pattern was expected which matches values of type ${wanted}`
        : `This expression has type ${found} but an expression was expected of type ${wanted}`;
      if (because) message += ` ${because}`;
      const left = printer.print(e.left);
      const right = printer.print(e.right);
      if (e.cyclic) message += `. The type variable ${left} occurs inside ${right}`;
      else if (left !== found || right !== wanted) message += `. Type ${left} is not compatible with type ${right}`;
      this.fail(message, loc);
    }
  }

  private enterLevel(): void { this.level++; }
  private leaveLevel(): void { this.level--; }
  private fresh(): TVar { return freshVar(this.level); }

  // ── Program ───────────────────────────────────────────────────────────────
  check(items: TopLevel[]): TypeCheckResult {
    const itemTypes: { values?: Map<string, Type>; expr?: Type }[] = [];
    let error: TypeCheckResult['error'];

    for (let index = 0; index < items.length; index++) {
      try {
        itemTypes.push(this.checkItem(items[index], this.scope));
      } catch (e) {
        if (!(e instanceof TypeCheckError)) throw e;
        error = { itemIndex: index, loc: e.loc, message: e.message };
        break;
      }
    }

    // Types are printed last, once every use has refined them. Variables that
    // stayed weak are numbered in the order they are first shown.
    const weakNames = new Map<TVar, string>();
    const text = (types: Map<string, Type>) =>
      new Map([...types].map(([name, type]) => [name, typeToText(type, weakNames)]));
    const recorded = this.recorded;
    return {
      error,
      warnings: this.warnings,
      items: itemTypes.map((item): ItemTypes => (
        item.values ? { kind: 'values', types: text(item.values) }
          : item.expr ? { kind: 'expr', type: typeToText(item.expr, weakNames) }
            : { kind: 'other' }
      )),
      globals: text(this.scope.values),
      typeAt(line, column) {
        let best: { loc: Loc; type: Type } | null = null;
        const size = (loc: Loc) => (loc.endLine - loc.line) * 10_000 + (loc.endColumn - loc.column);
        for (const entry of recorded) {
          const { loc } = entry;
          const after = line > loc.line || (line === loc.line && column >= loc.column);
          const before = line < loc.endLine || (line === loc.endLine && column < loc.endColumn);
          if (after && before && (!best || size(loc) <= size(best.loc))) best = entry;
        }
        return best && { type: typeToText(best.type, weakNames), loc: best.loc };
      },
    };
  }

  private checkItem(item: TopLevel, scope: Scope): { values?: Map<string, Type>; expr?: Type } {
    this.annotationVars = new Map();
    switch (item.kind) {
      case 'def':
        return { values: this.checkBindings(item.rec, item.bindings, scope, scope) };
      case 'typedecl':
        this.declareTypes(item.decls, scope);
        return {};
      case 'exceptiondecl': {
        const arg = item.arg ? this.resolveType(item.arg, scope, new Map(), 'annotation') : undefined;
        this.constructors.set(item.name, { name: item.name, result: tExn, arg, family: null });
        return {};
      }
      case 'open':
        this.openModule(item.module, scope, scope, item.loc);
        return {};
      case 'module': {
        const inner = new Scope(scope);
        this.modulePath.push(item.name);
        for (const member of item.items) this.checkItem(member, inner);
        this.modulePath.pop();
        for (const [name, type] of inner.values) scope.values.set(`${item.name}.${name}`, type);
        for (const [name, info] of inner.types) scope.types.set(`${item.name}.${name}`, info);
        return {};
      }
      case 'modulealias':
        this.openModule(item.target, scope, scope, item.loc, `${item.name}.`);
        return {};
      case 'moduletype':
        return {};
      default:
        return { expr: this.infer(item, scope) };
    }
  }

  /** Makes every `Module.x` visible from `from` available in `into` as `prefix + x`. */
  private openModule(module: string, from: Scope, into: Scope, loc: Loc, prefix = ''): void {
    const qualifier = module + '.';
    let found = false;
    for (const [name, type] of from.all((s) => s.values)) {
      if (!name.startsWith(qualifier)) continue;
      into.values.set(prefix + name.slice(qualifier.length), type);
      found = true;
    }
    for (const [name, info] of from.all((s) => s.types)) {
      if (!name.startsWith(qualifier)) continue;
      into.types.set(prefix + name.slice(qualifier.length), info);
      found = true;
    }
    if (!found) this.fail(`Unbound module ${module}`, loc);
  }

  // ── Type expressions ──────────────────────────────────────────────────────
  /** Resolves a standard-library signature; its variables are quantified. */
  resolveSignature(type: TypeExpr, scope: Scope): Type {
    const saved = this.level;
    this.level = GENERIC;
    try {
      return this.resolveType(type, scope, new Map(), 'annotation');
    } finally {
      this.level = saved;
    }
  }

  /**
   * Converts a type written in the source into a `Type`.
   * In a declaration every variable must be a parameter of the type; in an
   * annotation a new variable stands for a type still to be inferred.
   */
  private resolveType(
    type: TypeExpr, scope: Scope, vars: Map<string, Type>, mode: 'declaration' | 'annotation',
  ): Type {
    switch (type.kind) {
      case 'tvar': {
        let variable = vars.get(type.name);
        if (!variable) {
          if (mode === 'declaration') {
            this.fail(`The type variable ${type.name} is unbound in this type declaration`, type.loc);
          }
          variable = this.fresh();
          vars.set(type.name, variable);
        }
        return variable;
      }
      case 'tany':
        return this.fresh();
      case 'tarrow':
        return arrow(this.resolveType(type.param, scope, vars, mode), this.resolveType(type.result, scope, vars, mode));
      case 'ttuple':
        return tuple(type.elements.map((e) => this.resolveType(e, scope, vars, mode)));
      case 'tcon': {
        const info = scope.type(type.name);
        if (!info) this.fail(`Unbound type constructor ${type.name}`, type.loc);
        if (info.params.length !== type.args.length) {
          this.fail(
            `The type constructor ${type.name} expects ${info.params.length} argument(s), `
            + `but is here applied to ${type.args.length} argument(s)`,
            type.loc,
          );
        }
        const args = type.args.map((arg) => this.resolveType(arg, scope, vars, mode));
        if (info.body.kind === 'alias') {
          return substitute(info.body.type, new Map(info.params.map((p, i) => [p, args[i]])));
        }
        return con(info.key, ...args);
      }
    }
  }

  // ── Type declarations ─────────────────────────────────────────────────────
  /** Declares a group of possibly mutually recursive types. */
  private declareTypes(defs: TypeDef[], scope: Scope): void {
    // First the names, so that the bodies can refer to any type of the group.
    const infos = defs.map((def) => {
      const base = [...this.modulePath, def.name].join('.');
      let key = base;
      for (let n = 2; this.typeKeys.has(key); n++) key = `${base}/${n}`;
      this.typeKeys.add(key);
      const info: TypeInfo = {
        key,
        params: def.params.map(() => freshVar(GENERIC)),
        body: { kind: 'abstract' },
      };
      scope.types.set(def.name, info);
      return info;
    });

    defs.forEach((def, i) => {
      const info = infos[i];
      const vars = new Map<string, Type>();
      def.params.forEach((name, j) => {
        if (vars.has(name)) this.fail(`The type parameter ${name} occurs several times`, def.loc);
        vars.set(name, info.params[j]);
      });
      const result = con(info.key, ...info.params);

      switch (def.body.kind) {
        case 'alias': {
          const body = def.body.type;
          if (body.kind === 'tcon' && body.name === def.name) {
            this.fail(`The type abbreviation ${def.name} is cyclic`, def.loc);
          }
          info.body = { kind: 'alias', type: this.resolveType(body, scope, vars, 'declaration') };
          break;
        }
        case 'variant': {
          info.body = { kind: 'variant' };
          const family: ConstructorInfo[] = [];
          for (const ctor of def.body.constructors) {
            if (family.some((c) => c.name === ctor.name)) {
              this.fail(`Two constructors are named ${ctor.name}`, ctor.loc);
            }
            const arg = ctor.arg ? this.resolveType(ctor.arg, scope, vars, 'declaration') : undefined;
            const entry = { name: ctor.name, result, arg, family };
            family.push(entry);
            this.constructors.set(ctor.name, entry);
          }
          break;
        }
        case 'record': {
          const record: RecordInfo = { result, fields: [] };
          for (const field of def.body.fields) {
            if (record.fields.some((f) => f.name === field.name)) {
              this.fail(`Two labels are named ${field.name}`, field.loc);
            }
            record.fields.push({
              name: field.name,
              mutable: field.mutable,
              type: this.resolveType(field.type, scope, vars, 'declaration'),
              record,
            });
          }
          info.body = { kind: 'record', record };
          for (const field of record.fields) {
            const known = this.labels.get(field.name);
            if (known) known.push(field);
            else this.labels.set(field.name, [field]);
          }
          break;
        }
        case 'abstract':
          break;
      }
    });

    this.inferVariance(infos, defs);
  }

  /**
   * Finds which parameters of the declared types are covariant: those that
   * never occur to the left of an arrow, in a mutable field, or as an invariant
   * argument. Recursive types start optimistic and lose covariance until stable.
   */
  private inferVariance(infos: TypeInfo[], defs: TypeDef[]): void {
    for (const info of infos) this.variance.set(info.key, info.params.map(() => true));

    const bodies = infos.map((info, i): { type: Type; mutable: boolean }[] => {
      const body = defs[i].body;
      if (body.kind === 'variant') {
        return body.constructors.flatMap((c) => {
          const arg = this.constructors.get(c.name)?.arg;
          return arg ? [{ type: arg, mutable: false }] : [];
        });
      }
      if (info.body.kind === 'record') return info.body.record.fields.map((f) => ({ type: f.type, mutable: f.mutable }));
      return [];
    });

    for (let changed = true; changed;) {
      changed = false;
      infos.forEach((info, i) => {
        if (defs[i].body.kind === 'abstract') {
          if (info.params.length > 0 && this.variance.get(info.key)!.some(Boolean)) {
            this.variance.set(info.key, info.params.map(() => false));
            changed = true;
          }
          return;
        }
        const invariant = new Set<TVar>();
        for (const { type, mutable } of bodies[i]) this.collectInvariant(type, !mutable, invariant);
        const current = this.variance.get(info.key)!;
        info.params.forEach((param, j) => {
          if (current[j] && invariant.has(param)) {
            current[j] = false;
            changed = true;
          }
        });
      });
    }
  }

  /** Adds to `out` the variables of `type` that occur in a non-covariant position. */
  private collectInvariant(type: Type, covariant: boolean, out: Set<TVar>): void {
    const t = prune(type);
    if (t.kind === 'var') {
      if (!covariant) out.add(t);
      return;
    }
    if (t.name === ARROW) {
      this.collectInvariant(t.args[0], false, out);
      this.collectInvariant(t.args[1], covariant, out);
      return;
    }
    const variance = t.name === TUPLE ? undefined : this.variance.get(t.name);
    t.args.forEach((arg, i) => {
      this.collectInvariant(arg, covariant && (t.name === TUPLE || variance?.[i] === true), out);
    });
  }

  /**
   * Generalizes the type of an expansive binding as far as is sound (the
   * relaxed value restriction, Garrigue 2004): variables that occur only in
   * covariant positions cannot be reached by a mutation, so `List.rev []` has
   * type `'a list` while `ref []` keeps a weak variable.
   */
  private generalizeExpansive(type: Type): void {
    const invariant = new Set<TVar>();
    this.collectInvariant(type, true, invariant);
    for (const variable of invariant) lowerLevels(variable, this.level);
    generalize(type, this.level);
  }

  // ── Bindings ──────────────────────────────────────────────────────────────
  /**
   * Checks `let [rec] p1 = e1 and p2 = e2`. Expressions are checked in `scope`
   * (or in `target` when recursive) and the variables are bound in `target`.
   * Returns the type of every bound variable.
   */
  private checkBindings(rec: boolean, bindings: LetBinding[], scope: Scope, target: Scope): Map<string, Type> {
    const bound: { vars: Map<string, Type>; expansive: boolean }[] = [];

    this.enterLevel();
    if (rec) {
      const patterns = bindings.map((b) => {
        const vars = new Map<string, Type>();
        const type = this.inferPattern(b.pattern, vars, scope);
        for (const [name, t] of vars) target.values.set(name, t);
        return { type, vars };
      });
      bindings.forEach((b, i) => {
        // Passing the expected type down lets a wrong recursive call be
        // reported at the call rather than on the whole definition.
        const type = b.expr.kind === 'fun'
          ? this.inferFunction(b.expr, target, patterns[i].type)
          : this.infer(b.expr, target);
        this.expect(type, patterns[i].type, b.expr.loc);
        bound.push({ vars: patterns[i].vars, expansive: !this.isNonExpansive(b.expr) });
      });
    } else {
      for (const b of bindings) {
        const type = this.infer(b.expr, scope);
        const vars = new Map<string, Type>();
        const patternType = this.inferPattern(b.pattern, vars, scope);
        this.expect(type, patternType, b.expr.loc);
        bound.push({ vars, expansive: !this.isNonExpansive(b.expr) });
      }
    }
    this.leaveLevel();

    const all = new Map<string, Type>();
    bindings.forEach((b, i) => {
      for (const [name, type] of bound[i].vars) {
        // The value restriction: only syntactic values may be polymorphic.
        if (bound[i].expansive) this.generalizeExpansive(type);
        else generalize(type, this.level);
        if (all.has(name)) this.fail(`Variable ${name} is bound several times in this matching`, b.pattern.loc);
        all.set(name, type);
      }
      this.warnIfRefutable(b.pattern);
    });
    for (const [name, type] of all) target.values.set(name, type);
    return all;
  }

  /** Whether evaluating `expr` cannot allocate mutable state or run arbitrary code. */
  private isNonExpansive(expr: Expr): boolean {
    switch (expr.kind) {
      case 'literal': case 'unit': case 'var': case 'fun':
        return true;
      case 'constructor':
        return !expr.arg || this.isNonExpansive(expr.arg);
      case 'tuple': case 'list':
        return expr.elements.every((e) => this.isNonExpansive(e));
      case 'array':
        return expr.elements.length === 0;
      case 'cons':
        return this.isNonExpansive(expr.head) && this.isNonExpansive(expr.tail);
      case 'annot':
        return this.isNonExpansive(expr.expr);
      case 'localopen':
        return this.isNonExpansive(expr.body);
      case 'let':
        return expr.bindings.every((b) => this.isNonExpansive(b.expr)) && this.isNonExpansive(expr.body);
      case 'if':
        return this.isNonExpansive(expr.then) && (!expr.else || this.isNonExpansive(expr.else));
      case 'sequence':
        return this.isNonExpansive(expr.exprs[expr.exprs.length - 1]);
      case 'field':
        return this.isNonExpansive(expr.expr);
      case 'record':
        return (!expr.base || this.isNonExpansive(expr.base))
          && expr.fields.every((f) => this.isNonExpansive(f.value)
            && !(this.labels.get(f.name)?.some((label) => label.mutable)));
      default:
        return false;
    }
  }

  // ── Expressions ───────────────────────────────────────────────────────────
  private infer(expr: Expr, scope: Scope): Type {
    const type = this.inferExpr(expr, scope);
    this.recorded.push({ loc: expr.loc, type });
    return type;
  }

  private lookupValue(name: string, scope: Scope, loc: Loc): Type {
    const type = scope.value(name);
    if (type) return instantiate(type, this.level);
    const dot = name.lastIndexOf('.');
    if (dot > 0) {
      const module = name.slice(0, dot);
      const qualifier = module + '.';
      const exists = [...scope.all((s) => s.values).keys(), ...scope.all((s) => s.types).keys()]
        .some((n) => n.startsWith(qualifier));
      if (!exists) this.fail(`Unbound module ${module}`, loc);
    }
    const shown = /^[A-Za-z_]/.test(name) ? name : `(${name})`;
    return this.fail(`Unbound value ${shown}`, loc);
  }

  private lookupConstructor(name: string, loc: Loc): { result: Type; arg?: Type; info: ConstructorInfo } {
    const info = this.constructors.get(name);
    if (!info) this.fail(`Unbound constructor ${name}`, loc);
    const mapping = new Map<TVar, Type>();
    return {
      info,
      result: instantiate(info.result, this.level, mapping),
      arg: info.arg && instantiate(info.arg, this.level, mapping),
    };
  }

  private checkConstructorArity(name: string, expects: boolean, given: boolean, loc: Loc): void {
    if (expects === given) return;
    this.fail(
      `The constructor ${name} expects ${expects ? 1 : 0} argument(s), `
      + `but is applied here to ${given ? 1 : 0} argument(s)`,
      loc,
    );
  }

  private inferExpr(expr: Expr, scope: Scope): Type {
    switch (expr.kind) {
      case 'literal':
        return { int: tInt, float: tFloat, string: tString, char: tChar, bool: tBool }[expr.type];
      case 'unit':
        return tUnit;
      case 'var':
        return this.lookupValue(expr.name, scope, expr.loc);

      case 'constructor': {
        const { result, arg } = this.lookupConstructor(expr.name, expr.loc);
        this.checkConstructorArity(expr.name, arg !== undefined, expr.arg !== undefined, expr.loc);
        if (expr.arg && arg) this.checkArgument(expr.arg, arg, scope);
        return result;
      }

      case 'fun':
        return this.inferFunctionBody(expr, scope);

      case 'app':
        return this.inferApplication(this.infer(expr.func, scope), expr.args, scope, expr.func.loc);

      case 'binop': {
        const operator = this.lookupValue(expr.op, scope, expr.loc);
        return this.inferApplication(operator, [expr.left, expr.right], scope, expr.loc);
      }

      case 'unary': {
        const type = expr.op === '-' ? tInt : tFloat;
        this.expect(this.infer(expr.expr, scope), type, expr.expr.loc);
        return type;
      }

      case 'if': {
        this.expect(this.infer(expr.cond, scope), tBool, expr.cond.loc, 'because it is in the condition of an if-statement');
        const then = this.infer(expr.then, scope);
        if (!expr.else) {
          this.expect(then, tUnit, expr.then.loc, 'because it is in the result of a conditional with no else branch');
          return tUnit;
        }
        this.expect(this.infer(expr.else, scope), then, expr.else.loc);
        return then;
      }

      case 'match': {
        const scrutinee = this.infer(expr.expr, scope);
        const result = this.inferCases(expr.cases, scrutinee, scope);
        this.checkCoverage(expr.cases, expr.loc);
        return result;
      }

      case 'try': {
        const body = this.infer(expr.expr, scope);
        return this.inferCases(expr.cases, tExn, scope, body);
      }

      case 'tuple':
        return tuple(expr.elements.map((e) => this.infer(e, scope)));

      case 'list': case 'array': {
        const element = this.fresh();
        for (const e of expr.elements) this.expect(this.infer(e, scope), element, e.loc);
        return expr.kind === 'list' ? listOf(element) : arrayOf(element);
      }

      case 'cons': {
        const head = this.infer(expr.head, scope);
        this.expect(this.infer(expr.tail, scope), listOf(head), expr.tail.loc);
        return listOf(head);
      }

      case 'sequence': {
        let type: Type = tUnit;
        expr.exprs.forEach((e, i) => {
          type = prune(this.infer(e, scope));
          if (i === expr.exprs.length - 1 || type.kind === 'var' || type.name === 'unit') return;
          this.warnings.push({
            loc: e.loc,
            message: isArrow(type)
              ? 'Warning 5 [ignored-partial-application]: this function application is partial, maybe some arguments are missing.'
              : 'Warning 10 [non-unit-statement]: this expression should have type unit.',
          });
        });
        return type;
      }

      case 'let': {
        const inner = new Scope(scope);
        this.checkBindings(expr.rec, expr.bindings, scope, inner);
        return this.infer(expr.body, inner);
      }

      case 'record':
        return this.inferRecord(expr, scope);

      case 'field':
        return this.resolveField(expr.field, this.infer(expr.expr, scope), expr.expr.loc, expr.loc).field;

      case 'setfield': {
        const { field, info } = this.resolveField(expr.field, this.infer(expr.expr, scope), expr.expr.loc, expr.loc);
        if (!info.mutable) this.fail(`The record field ${expr.field} is not mutable`, expr.loc);
        this.checkArgument(expr.value, field, scope);
        return tUnit;
      }

      case 'index': {
        const target = this.infer(expr.expr, scope);
        if (expr.target === 'string') {
          this.expect(target, tString, expr.expr.loc);
          this.expect(this.infer(expr.index, scope), tInt, expr.index.loc);
          return tChar;
        }
        const element = this.fresh();
        this.expect(target, arrayOf(element), expr.expr.loc);
        this.expect(this.infer(expr.index, scope), tInt, expr.index.loc);
        return element;
      }

      case 'setindex': {
        const element = this.fresh();
        this.expect(this.infer(expr.expr, scope), arrayOf(element), expr.expr.loc);
        this.expect(this.infer(expr.index, scope), tInt, expr.index.loc);
        this.checkArgument(expr.value, element, scope);
        return tUnit;
      }

      case 'for': {
        this.expect(this.infer(expr.start, scope), tInt, expr.start.loc);
        this.expect(this.infer(expr.end, scope), tInt, expr.end.loc);
        const inner = new Scope(scope);
        inner.values.set(expr.var, tInt);
        this.infer(expr.body, inner);
        return tUnit;
      }

      case 'while':
        this.expect(this.infer(expr.cond, scope), tBool, expr.cond.loc, 'because it is in the condition of a while-loop');
        this.infer(expr.body, scope);
        return tUnit;

      case 'assert':
        // `assert false` never returns, so it fits any type.
        if (expr.expr.kind === 'literal' && expr.expr.value === false) return this.fresh();
        this.expect(this.infer(expr.expr, scope), tBool, expr.expr.loc);
        return tUnit;

      case 'localopen': {
        const inner = new Scope(scope);
        this.openModule(expr.module, scope, inner, expr.loc);
        return this.infer(expr.body, inner);
      }

      case 'annot': {
        const type = this.resolveType(expr.type, scope, this.annotationVars, 'annotation');
        this.checkArgument(expr.expr, type, scope);
        return type;
      }
    }
  }

  /**
   * Types a function. When the type it must have is already known to be an
   * arrow (the function is recursive), the parameters take the expected types
   * before the body is checked.
   */
  private inferFunctionBody(expr: Extract<Expr, { kind: 'fun' }>, scope: Scope, expected?: Type): Type {
    const inner = new Scope(scope);
    let remaining = expected;
    const params = expr.params.map((p) => {
      const vars = new Map<string, Type>();
      const type = this.inferPattern(p, vars, scope);
      for (const [name, t] of vars) {
        if (inner.values.has(name)) this.fail(`Variable ${name} is bound several times in this matching`, p.loc);
        inner.values.set(name, t);
      }
      this.warnIfRefutable(p);
      if (remaining) {
        const result = this.fresh();
        this.expect(arrow(type, result), remaining, p.loc);
        remaining = result;
      }
      return type;
    });
    const body = this.infer(expr.body, inner);
    if (remaining) this.expect(body, remaining, expr.body.loc);
    return params.reduceRight((result: Type, param) => arrow(param, result), body);
  }

  private inferFunction(expr: Extract<Expr, { kind: 'fun' }>, scope: Scope, expected: Type): Type {
    const type = this.inferFunctionBody(expr, scope, expected);
    this.recorded.push({ loc: expr.loc, type });
    return type;
  }

  /** Types `f a1 ... an` given the type of `f`. */
  private inferApplication(funcType: Type, args: Expr[], scope: Scope, funcLoc: Loc): Type {
    const original = funcType;
    let current = funcType;
    args.forEach((arg, index) => {
      const func = prune(current);
      let param: Type;
      let result: Type;
      if (func.kind === 'con' && func.name === ARROW) {
        [param, result] = func.args;
      } else if (func.kind === 'var') {
        param = this.fresh();
        result = this.fresh();
        unify(func, arrow(param, result));
      } else {
        const printed = new TypePrinter().print(original);
        this.fail(
          index > 0 || isArrow(prune(original))
            ? `This function has type ${printed}. It is applied to too many arguments; maybe you forgot a \`;'.`
            : `This expression has type ${printed}. This is not a function; it cannot be applied.`,
          index > 0 ? arg.loc : funcLoc,
        );
      }
      this.checkArgument(arg, param, scope);
      current = result;
    });
    return current;
  }

  /** Checks that `expr` has type `expected`. */
  private checkArgument(expr: Expr, expected: Type, scope: Scope): void {
    const wanted = prune(expected);
    // A string literal where a format is expected: `Printf.printf "%d\n"`.
    if (expr.kind === 'literal' && expr.type === 'string' && wanted.kind === 'con' && wanted.name === 'format') {
      const [chain, , result] = wanted.args;
      let conversions: (keyof typeof FORMAT_TYPES)[];
      try {
        conversions = formatArgumentTypes(expr.value as string);
      } catch (e) {
        if (e instanceof FormatError) this.fail(e.message.replace(/^Printf: t/, 'T'), expr.loc);
        throw e;
      }
      const type = conversions.reduceRight((rest: Type, c) => arrow(FORMAT_TYPES[c], rest), result);
      this.recorded.push({ loc: expr.loc, type: wanted });
      this.expect(type, chain, expr.loc);
      return;
    }
    this.expect(this.infer(expr, scope), expected, expr.loc);
  }

  /** Types the cases of a `match`, `function` or `try`; every body must have type `result`. */
  private inferCases(cases: MatchCase[], scrutinee: Type, scope: Scope, result: Type = this.fresh()): Type {
    for (const c of cases) {
      const inner = new Scope(scope);
      const vars = new Map<string, Type>();
      const patternType = this.inferPattern(c.pattern, vars, scope);
      this.expect(patternType, scrutinee, c.pattern.loc, '', 'pattern');
      for (const [name, type] of vars) inner.values.set(name, type);
      if (c.guard) this.expect(this.infer(c.guard, inner), tBool, c.guard.loc);
      this.expect(this.infer(c.body, inner), result, c.body.loc);
    }
    return result;
  }

  // ── Records ───────────────────────────────────────────────────────────────
  /** The most recently declared record type that has all of `names`. */
  private recordWithLabels(names: string[], loc: Loc): RecordInfo {
    const candidates = this.labels.get(names[0]);
    if (!candidates) this.fail(`Unbound record field ${names[0]}`, loc);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const record = candidates[i].record;
      if (names.every((name) => record.fields.some((f) => f.name === name))) return record;
    }
    const record = candidates[candidates.length - 1].record;
    const stranger = names.find((name) => !record.fields.some((f) => f.name === name))!;
    const owner = new TypePrinter().print(record.result);
    return this.fail(
      this.labels.has(stranger)
        ? `The record field ${stranger} belongs to another type than ${owner}`
        : `Unbound record field ${stranger}`,
      loc,
    );
  }

  private instantiateRecord(record: RecordInfo): { type: Type; fields: Map<string, { type: Type; info: FieldInfo }> } {
    const mapping = new Map<TVar, Type>();
    const type = instantiate(record.result, this.level, mapping);
    const fields = new Map(record.fields.map((f) =>
      [f.name, { type: instantiate(f.type, this.level, mapping), info: f }] as const));
    return { type, fields };
  }

  /** Types `e.field`, choosing the record type from the type of `e` when it is known. */
  private resolveField(name: string, target: Type, targetLoc: Loc, loc: Loc): { field: Type; info: FieldInfo } {
    const known = prune(target);
    const candidates = this.labels.get(name);
    if (!candidates) this.fail(`Unbound record field ${name}`, loc);
    const matching = known.kind === 'con'
      ? candidates.find((f) => f.record.result.name === known.name)
      : undefined;
    const record = (matching ?? candidates[candidates.length - 1]).record;
    const { type, fields } = this.instantiateRecord(record);
    this.expect(target, type, targetLoc);
    const field = fields.get(name)!;
    return { field: field.type, info: field.info };
  }

  private inferRecord(expr: Extract<Expr, { kind: 'record' }>, scope: Scope): Type {
    const names = expr.fields.map((f) => f.name);
    const duplicate = names.find((name, i) => names.indexOf(name) !== i);
    if (duplicate) this.fail(`The record field ${duplicate} is defined several times`, expr.loc);

    const record = this.recordWithLabels(names, expr.loc);
    const { type, fields } = this.instantiateRecord(record);
    if (expr.base) {
      this.expect(this.infer(expr.base, scope), type, expr.base.loc);
    } else {
      const missing = record.fields.filter((f) => !names.includes(f.name)).map((f) => f.name);
      if (missing.length > 0) this.fail(`Some record fields are undefined: ${missing.join(' ')}`, expr.loc);
    }
    for (const field of expr.fields) this.checkArgument(field.value, fields.get(field.name)!.type, scope);
    return type;
  }

  // ── Patterns ──────────────────────────────────────────────────────────────
  /** Types a pattern and collects the variables it binds into `vars`. */
  private inferPattern(pattern: Pattern, vars: Map<string, Type>, scope: Scope): Type {
    const bind = (name: string, type: Type, loc: Loc): void => {
      if (vars.has(name)) this.fail(`Variable ${name} is bound several times in this matching`, loc);
      vars.set(name, type);
      this.recorded.push({ loc, type });
    };

    switch (pattern.kind) {
      case 'pwild':
        return this.fresh();
      case 'pvar': {
        const type = this.fresh();
        bind(pattern.name, type, pattern.loc);
        return type;
      }
      case 'punit':
        return tUnit;
      case 'pliteral':
        return { int: tInt, float: tFloat, string: tString, char: tChar, bool: tBool }[pattern.type];
      case 'prange':
        return tChar;
      case 'ptuple':
        return tuple(pattern.elements.map((p) => this.inferPattern(p, vars, scope)));
      case 'plist': case 'parray': {
        const element = this.fresh();
        for (const p of pattern.elements) {
          this.expect(this.inferPattern(p, vars, scope), element, p.loc, '', 'pattern');
        }
        return pattern.kind === 'plist' ? listOf(element) : arrayOf(element);
      }
      case 'pcons': {
        const head = this.inferPattern(pattern.head, vars, scope);
        this.expect(this.inferPattern(pattern.tail, vars, scope), listOf(head), pattern.tail.loc, '', 'pattern');
        return listOf(head);
      }
      case 'pconstructor': {
        const { result, arg } = this.lookupConstructor(pattern.name, pattern.loc);
        this.checkConstructorArity(pattern.name, arg !== undefined, pattern.arg !== undefined, pattern.loc);
        if (pattern.arg && arg) {
          this.expect(this.inferPattern(pattern.arg, vars, scope), arg, pattern.arg.loc, '', 'pattern');
        }
        return result;
      }
      case 'precord': {
        if (pattern.fields.length === 0) this.fail('A record pattern needs at least one field', pattern.loc);
        const record = this.recordWithLabels(pattern.fields.map((f) => f.name), pattern.loc);
        this.patternRecords.set(pattern, record);
        const { type, fields } = this.instantiateRecord(record);
        for (const field of pattern.fields) {
          const expected = fields.get(field.name)!.type;
          this.expect(this.inferPattern(field.pattern, vars, scope), expected, field.pattern.loc, '', 'pattern');
        }
        return type;
      }
      case 'por': {
        const left = new Map<string, Type>();
        const right = new Map<string, Type>();
        const type = this.inferPattern(pattern.left, left, scope);
        this.expect(this.inferPattern(pattern.right, right, scope), type, pattern.right.loc, '', 'pattern');
        for (const name of new Set([...left.keys(), ...right.keys()])) {
          const a = left.get(name);
          const b = right.get(name);
          if (!a || !b) this.fail(`Variable ${name} must occur on both sides of this | pattern`, pattern.loc);
          this.expect(b, a, pattern.right.loc, '', 'pattern');
          if (vars.has(name)) this.fail(`Variable ${name} is bound several times in this matching`, pattern.loc);
          vars.set(name, a);
        }
        return type;
      }
      case 'palias': {
        const type = this.inferPattern(pattern.pattern, vars, scope);
        bind(pattern.name, type, pattern.loc);
        return type;
      }
      case 'pannot': {
        const type = this.resolveType(pattern.type, scope, this.annotationVars, 'annotation');
        this.expect(this.inferPattern(pattern.pattern, vars, scope), type, pattern.pattern.loc, '', 'pattern');
        return type;
      }
    }
  }

  // ── Exhaustiveness ────────────────────────────────────────────────────────
  private toPat(pattern: Pattern): Pat {
    switch (pattern.kind) {
      case 'pwild': case 'pvar':
        return WILD;
      case 'palias': case 'pannot':
        return this.toPat(pattern.pattern);
      case 'por':
        return { kind: 'or', left: this.toPat(pattern.left), right: this.toPat(pattern.right) };
      case 'punit':
        return { kind: 'con', name: '()', args: [], family: UNIT_FAMILY };
      case 'pliteral': {
        if (pattern.type === 'bool') return { kind: 'con', name: String(pattern.value), args: [], family: BOOL_FAMILY };
        const family = { int: INT_FAMILY, float: FLOAT_FAMILY, string: STRING_FAMILY, char: CHAR_FAMILY }[pattern.type];
        const text = pattern.type === 'string' ? JSON.stringify(pattern.value)
          : pattern.type === 'char' ? `'${pattern.value}'`
            : String(pattern.value);
        return { kind: 'con', name: text, args: [], family };
      }
      case 'prange':
        return { kind: 'con', name: `'${pattern.low}'..'${pattern.high}'`, args: [], family: CHAR_FAMILY };
      case 'ptuple': {
        const arity = pattern.elements.length;
        return {
          kind: 'con',
          name: `tuple${arity}`,
          args: pattern.elements.map((p) => this.toPat(p)),
          family: { kind: 'finite', constructors: [{ name: `tuple${arity}`, arity }] },
          show: (args) => `(${args.join(', ')})`,
        };
      }
      case 'plist':
        return pattern.elements.reduceRight<Pat>(
          (tail, head) => ({ kind: 'con', name: '::', args: [this.toPat(head), tail], family: LIST_FAMILY }),
          { kind: 'con', name: '[]', args: [], family: LIST_FAMILY },
        );
      case 'pcons':
        return { kind: 'con', name: '::', args: [this.toPat(pattern.head), this.toPat(pattern.tail)], family: LIST_FAMILY };
      case 'parray':
        return {
          kind: 'con',
          name: `array${pattern.elements.length}`,
          args: pattern.elements.map((p) => this.toPat(p)),
          family: OPEN_FAMILY,
          show: (args) => `[|${args.join('; ')}|]`,
        };
      case 'pconstructor': {
        const info = this.constructors.get(pattern.name)!;
        const family: Family = info.family
          ? { kind: 'finite', constructors: info.family.map((c) => ({ name: c.name, arity: c.arg ? 1 : 0 })) }
          : OPEN_FAMILY;
        return { kind: 'con', name: pattern.name, args: pattern.arg ? [this.toPat(pattern.arg)] : [], family };
      }
      case 'precord': {
        const record = this.patternRecords.get(pattern)!;
        const labels = record.fields.map((f) => f.name);
        return {
          kind: 'con',
          name: 'record',
          args: labels.map((label) => {
            const field = pattern.fields.find((f) => f.name === label);
            return field ? this.toPat(field.pattern) : WILD;
          }),
          family: { kind: 'finite', constructors: [{ name: 'record', arity: labels.length }] },
          show: (args) => `{${labels.map((label, i) => `${label} = ${args[i]}`).join('; ')}}`,
        };
      }
    }
  }

  private checkCoverage(cases: MatchCase[], loc: Loc): void {
    const report = checkMatch(cases.map((c) => ({ pattern: this.toPat(c.pattern), guarded: c.guard !== undefined })));
    for (const index of report.redundant) {
      this.warnings.push({
        loc: cases[index].pattern.loc,
        message: 'Warning 11 [redundant-case]: this match case is unused.',
      });
    }
    if (report.unmatched !== null) this.warnUnmatched(report.unmatched, loc);
  }

  private warnUnmatched(example: string, loc: Loc): void {
    this.warnings.push({
      loc,
      message: 'Warning 8 [partial-match]: this pattern-matching is not exhaustive. '
        + `Here is an example of a case that is not matched: ${example}`,
    });
  }

  /** Warns when a pattern bound by `let` or `fun` can fail to match. */
  private warnIfRefutable(pattern: Pattern): void {
    if (pattern.kind === 'pvar' || pattern.kind === 'pwild' || pattern.kind === 'punit') return;
    const report = checkMatch([{ pattern: this.toPat(pattern), guarded: false }]);
    if (report.unmatched !== null) this.warnUnmatched(report.unmatched, pattern.loc);
  }
}

/** Type-checks a parsed program. Never throws on ill-typed input. */
export function typecheck(program: TopLevel[]): TypeCheckResult {
  return new Checker(prelude()).check(program);
}
