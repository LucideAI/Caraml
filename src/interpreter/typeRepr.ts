// ══════════════════════════════════════════════════════════════════════════════
// Types of the static type checker: representation, unification, printing.
//
// Inference is Hindley-Milner with destructive unification. Generalization is
// level-based (Rémy): every type variable remembers the nesting depth of the
// `let` that created it, and leaving a `let` generalizes the variables that are
// deeper than the current level. This avoids scanning the environment.
// ══════════════════════════════════════════════════════════════════════════════

export type Type = TVar | TCon;

export interface TVar {
  kind: 'var';
  id: number;
  /** Depth of the `let` that owns the variable, or `GENERIC` once quantified. */
  level: number;
  /** Set when the variable has been unified with another type. */
  link: Type | null;
}

/** A type constructor applied to arguments: `int`, `'a list`, `a -> b`, `a * b`. */
export interface TCon {
  kind: 'con';
  name: string;
  args: Type[];
}

/** Level of a quantified variable: `'a` in `val id : 'a -> 'a`. */
export const GENERIC = Number.MAX_SAFE_INTEGER;

let nextVarId = 0;

export function freshVar(level: number): TVar {
  return { kind: 'var', id: nextVarId++, level, link: null };
}

export function con(name: string, ...args: Type[]): TCon {
  return { kind: 'con', name, args };
}

export const ARROW = '->';
export const TUPLE = '*';

export const tInt = con('int');
export const tFloat = con('float');
export const tString = con('string');
export const tChar = con('char');
export const tBool = con('bool');
export const tUnit = con('unit');
export const tExn = con('exn');

export const arrow = (param: Type, result: Type): TCon => con(ARROW, param, result);
export const tuple = (elements: Type[]): TCon => ({ kind: 'con', name: TUPLE, args: elements });
export const listOf = (element: Type): TCon => con('list', element);
export const arrayOf = (element: Type): TCon => con('array', element);

/**
 * While a unification is attempted, every variable it changes is logged here
 * so that a failed attempt can be undone and the types printed as they were.
 */
let trail: { variable: TVar; level: number }[] | null = null;

/** Follows the links of unified variables, compressing the path. */
export function prune(type: Type): Type {
  if (type.kind !== 'var' || type.link === null) return type;
  const target = prune(type.link);
  // Compressing during an attempt would survive its undo.
  if (trail === null) type.link = target;
  return target;
}

// ── Unification ─────────────────────────────────────────────────────────────
export class UnifyError extends Error {
  /** The innermost pair of types that could not be unified. */
  readonly left: Type;
  readonly right: Type;
  /** True when a variable would have to contain itself: `'a = 'a -> 'b`. */
  readonly cyclic: boolean;

  constructor(left: Type, right: Type, cyclic = false) {
    super('Types do not unify');
    this.left = left;
    this.right = right;
    this.cyclic = cyclic;
  }
}

/**
 * Checks that `variable` does not occur in `type` and lowers the level of the
 * variables of `type` to that of `variable`, so they are not generalized too
 * early once the two are unified.
 */
function occursAndAdjust(variable: TVar, type: Type, root: Type): void {
  const t = prune(type);
  if (t.kind === 'var') {
    if (t === variable) throw new UnifyError(variable, root, true);
    if (t.level > variable.level) {
      trail?.push({ variable: t, level: t.level });
      t.level = variable.level;
    }
    return;
  }
  for (const arg of t.args) occursAndAdjust(variable, arg, root);
}

function bind(variable: TVar, type: Type): void {
  occursAndAdjust(variable, type, type);
  trail?.push({ variable, level: variable.level });
  variable.link = type;
}

function unifyRec(a: Type, b: Type): void {
  const left = prune(a);
  const right = prune(b);
  if (left === right) return;
  if (left.kind === 'var') return bind(left, right);
  if (right.kind === 'var') return bind(right, left);
  if (left.name !== right.name || left.args.length !== right.args.length) {
    throw new UnifyError(left, right);
  }
  for (let i = 0; i < left.args.length; i++) unifyRec(left.args[i], right.args[i]);
}

/**
 * Makes `a` and `b` the same type, or throws a `UnifyError` and leaves both
 * exactly as they were.
 */
export function unify(a: Type, b: Type): void {
  trail = [];
  try {
    unifyRec(a, b);
  } catch (e) {
    for (let i = trail.length - 1; i >= 0; i--) {
      trail[i].variable.link = null;
      trail[i].variable.level = trail[i].level;
    }
    throw e;
  } finally {
    trail = null;
  }
}

// ── Generalization and instantiation ────────────────────────────────────────
/** Quantifies the variables of `type` created deeper than `level`. */
export function generalize(type: Type, level: number): void {
  const t = prune(type);
  if (t.kind === 'var') {
    if (t.level > level) t.level = GENERIC;
    return;
  }
  for (const arg of t.args) generalize(arg, level);
}

/**
 * Moves the variables of `type` out to `level`. A binding that is not
 * generalized (the value restriction) leaves its variables to the enclosing
 * scope; without this, a later `let` at the same depth would quantify them.
 */
export function lowerLevels(type: Type, level: number): void {
  const t = prune(type);
  if (t.kind === 'var') {
    if (t.level !== GENERIC && t.level > level) t.level = level;
    return;
  }
  for (const arg of t.args) lowerLevels(arg, level);
}

/**
 * Replaces the quantified variables of `type` by fresh ones. Types instantiated
 * with the same `mapping` share their variables, which is how a constructor's
 * argument and result types stay linked.
 */
export function instantiate(type: Type, level: number, mapping: Map<TVar, Type> = new Map()): Type {
  const t = prune(type);
  if (t.kind === 'var') {
    if (t.level !== GENERIC) return t;
    let fresh = mapping.get(t);
    if (!fresh) {
      fresh = freshVar(level);
      mapping.set(t, fresh);
    }
    return fresh;
  }
  if (t.args.length === 0) return t;
  let changed = false;
  const args = t.args.map((arg) => {
    const copy = instantiate(arg, level, mapping);
    if (copy !== arg) changed = true;
    return copy;
  });
  return changed ? { kind: 'con', name: t.name, args } : t;
}

/** Replaces variables according to `mapping`; used to expand type abbreviations. */
export function substitute(type: Type, mapping: Map<TVar, Type>): Type {
  const t = prune(type);
  if (t.kind === 'var') return mapping.get(t) ?? t;
  if (t.args.length === 0) return t;
  return { kind: 'con', name: t.name, args: t.args.map((arg) => substitute(arg, mapping)) };
}

// ── Printing ────────────────────────────────────────────────────────────────
/** `'a`, `'b`, ..., `'z`, `'a1`, `'b1`, ... */
function variableName(index: number): string {
  const letter = String.fromCharCode(97 + (index % 26));
  const round = Math.floor(index / 26);
  return `'${letter}${round === 0 ? '' : round}`;
}

/**
 * Prints types the way OCaml does. One printer gives consistent names to the
 * variables of all the types it prints, so the two types of an error message
 * can be compared.
 */
export class TypePrinter {
  private names = new Map<TVar, string>();
  private generic = 0;
  private weakNames: Map<TVar, string> | undefined;

  /**
   * @param weakNames when given, variables that could not be generalized are
   *   printed `'_weak1`, `'_weak2`... as the toplevel does, numbered across
   *   every type printed with the same map. Otherwise all variables are `'a`, `'b`...
   */
  constructor(weakNames?: Map<TVar, string>) {
    this.weakNames = weakNames;
  }

  private nameOf(variable: TVar): string {
    if (this.weakNames && variable.level !== GENERIC) {
      let weak = this.weakNames.get(variable);
      if (!weak) {
        weak = `'_weak${this.weakNames.size + 1}`;
        this.weakNames.set(variable, weak);
      }
      return weak;
    }
    let name = this.names.get(variable);
    if (!name) {
      name = variableName(this.generic++);
      this.names.set(variable, name);
    }
    return name;
  }

  print(type: Type): string {
    const t = prune(type);
    if (t.kind === 'var') return this.nameOf(t);

    const isArrow = (x: Type) => { const p = prune(x); return p.kind === 'con' && p.name === ARROW; };
    const isTuple = (x: Type) => { const p = prune(x); return p.kind === 'con' && p.name === TUPLE; };
    const wrapped = (x: Type, needsParens: boolean) => (needsParens ? `(${this.print(x)})` : this.print(x));

    if (t.name === ARROW) {
      // Print the parameter first so that variables are named left to right.
      const param = wrapped(t.args[0], isArrow(t.args[0]));
      return `${param} -> ${this.print(t.args[1])}`;
    }
    if (t.name === TUPLE) {
      return t.args.map((arg) => wrapped(arg, isArrow(arg) || isTuple(arg))).join(' * ');
    }
    if (t.args.length === 0) return t.name;
    if (t.args.length === 1) {
      return `${wrapped(t.args[0], isArrow(t.args[0]) || isTuple(t.args[0]))} ${t.name}`;
    }
    return `(${t.args.map((arg) => this.print(arg)).join(', ')}) ${t.name}`;
  }
}

/** Prints one type as the toplevel shows it in `val x : ...`. */
export function typeToText(type: Type, weakNames: Map<TVar, string> = new Map()): string {
  return new TypePrinter(weakNames).print(type);
}
