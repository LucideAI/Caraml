import { OCamlError, RuntimeError, NO_LOC, UNIT, TRUE, FALSE, listFromArray } from './types';
import type { Loc, TypeDef, Value, VArray, VHashtbl, VList, VRef } from './types';
import { displayValue } from './display';
import { typeDefHead } from './format';
import type { Runtime } from './stdlib';

// ══════════════════════════════════════════════════════════════════════════════
// What compiled code and the standard library share at run time: output,
// exceptions, the primitive operators, polymorphic comparison, and the declared
// types needed to describe values.
// ══════════════════════════════════════════════════════════════════════════════

/** An OCaml exception in flight; `value` is the exception constructor. */
export class OCamlException extends OCamlError {
  value: Value;
  constructor(value: Value, loc: Loc = NO_LOC) {
    super(displayValue(value), loc.line, loc.column, 'Exception');
    this.value = value;
  }
}

export interface RuntimeOptions {
  /** Seed of `Random`, so that a run can be replayed exactly. */
  seed?: number;
  /** Clock behind `Sys.time`, in seconds. */
  clock?: () => number;
}

/** Output beyond this many characters stops the program: the console could not show it. */
const MAX_OUTPUT_LENGTH = 1_000_000;

export class RuntimeSupport implements Runtime {
  protected output: string[] = [];
  protected outputLength = 0;
  protected typeDefs: TypeDef[] = [];
  /** Constructor name -> position in its type, for `compare`. */
  private constructorIndex = new Map<string, number>([['None', 0], ['Some', 1]]);
  /** Constructor name -> printed type, e.g. `'a tree`. */
  private constructorType = new Map<string, string>([['None', "'a option"], ['Some', "'a option"]]);
  /** Constructors declared with several arguments, which OCaml stores in a single block. */
  private multiArgument = new Set<string>();
  private recordTypes: { name: string; fields: string[] }[] = [];
  private randomState: number;
  readonly clock: () => number;

  constructor(options: RuntimeOptions = {}) {
    this.randomState = (options.seed ?? Math.floor(Math.random() * 0x7fffffff)) | 0;
    this.clock = options.clock ?? (() => performance.now() / 1000);
  }

  // ── Services for the standard library ───────────────────────────────────
  // Errors are raised without a location; the machine adds the one of the
  // expression it is running.
  print(text: string): void {
    this.outputLength += text.length;
    if (this.outputLength > MAX_OUTPUT_LENGTH) {
      throw new RuntimeError(`Output limit exceeded (${MAX_OUTPUT_LENGTH.toLocaleString('en-US')} characters)`);
    }
    this.output.push(text);
  }

  raise(name: string, arg?: Value): never {
    throw new OCamlException({ tag: 'constructor', name, value: arg });
  }

  fail(message: string): never {
    throw new RuntimeError(message);
  }

  /** A pseudo-random number in [0, 1), from the mulberry32 generator. */
  random(): number {
    this.randomState = (this.randomState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.randomState ^ (this.randomState >>> 15), 1 | this.randomState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  seedRandom(seed: number): void {
    this.randomState = seed | 0;
  }

  allocRef(value: Value): VRef {
    return { tag: 'ref', value };
  }

  allocArray(elements: Value[]): VArray {
    return { tag: 'array', elements };
  }

  allocHashtbl(): VHashtbl {
    return { tag: 'hashtbl', table: new Map() };
  }

  display(value: Value): string {
    return displayValue(value);
  }

  // ── Declared types ──────────────────────────────────────────────────────
  registerType(def: TypeDef): void {
    this.typeDefs = this.typeDefs.filter((d) => d.name !== def.name);
    this.typeDefs.push(def);
    if (def.body.kind === 'variant') {
      def.body.constructors.forEach((c, i) => {
        this.constructorIndex.set(c.name, i);
        this.constructorType.set(c.name, typeDefHead(def));
        if (c.arg?.kind === 'ttuple') this.multiArgument.add(c.name);
        else this.multiArgument.delete(c.name);
      });
    } else if (def.body.kind === 'record') {
      this.recordTypes.push({ name: typeDefHead(def), fields: def.body.fields.map((f) => f.name) });
    }
  }

  registerException(name: string): void {
    this.constructorType.set(name, 'exn');
  }

  /** Whether `name` was declared as `C of a * b`, whose arguments are fields of its block. */
  hasSeveralArguments(name: string): boolean {
    return this.multiArgument.has(name);
  }

  /** The most recently declared record type with exactly these fields. */
  recordTypeOf(fields: Iterable<string>): { name: string; fields: string[] } | undefined {
    const names = new Set(fields);
    for (let i = this.recordTypes.length - 1; i >= 0; i--) {
      const type = this.recordTypes[i];
      if (type.fields.length === names.size && type.fields.every((f) => names.has(f))) return type;
    }
    return undefined;
  }

  // ── Operators ───────────────────────────────────────────────────────────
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
        if (a.tag !== 'ref') throw new RuntimeError(`The left-hand side of := must be a reference, not ${this.inferType(a)}`);
        a.value = b;
        return UNIT;
      default:
        return undefined;
    }
  }

  protected operandError(op: string, expected: string, a: Value, b: Value): never {
    const culprit = this.inferType(a).endsWith(expected) ? b : a;
    throw new RuntimeError(
      `Type error: ${op} expects operands of type ${expected}, but one has type ${this.inferType(culprit)}`,
    );
  }

  /**
   * OCaml's polymorphic `compare`. With `equality`, NaN is unequal to itself
   * (the semantics of `=`); otherwise NaN sorts below every other float.
   *
   * Compound values are compared with an explicit worklist, so deep structures
   * do not overflow the JavaScript stack.
   */
  compare(left: Value, right: Value, equality = false): number {
    const pending: Value[] = [];
    let a = left;
    let b = right;
    for (;;) {
      const c = this.compareHeads(a, b, equality, pending);
      if (c !== 0) return c;
      if (pending.length === 0) return 0;
      a = pending.pop()!;
      b = pending.pop()!;
    }
  }

  /**
   * Compares two values without entering their components, which are pushed on
   * `pending` in pairs, last ones first, when the outcome depends on them.
   */
  private compareHeads(a: Value, b: Value, equality: boolean, pending: Value[]): number {
    if (a.tag === 'int' && b.tag === 'int') return a.value === b.value ? 0 : a.value < b.value ? -1 : 1;
    if (a.tag === 'nil' || b.tag === 'nil') {
      if (a.tag === b.tag) return 0;
      return a.tag === 'nil' ? -1 : 1;
    }
    if (a.tag !== b.tag) {
      throw new RuntimeError(
        `Type error: cannot compare a value of type ${this.inferType(a)} with a value of type ${this.inferType(b)}`,
      );
    }
    const pushAll = (xs: Value[], ys: Value[]) => {
      for (let i = xs.length - 1; i >= 0; i--) pending.push(ys[i], xs[i]);
      return 0;
    };
    switch (a.tag) {
      case 'cons': {
        const other = b as typeof a;
        pending.push(other.tail, a.tail, other.head, a.head);
        return 0;
      }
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
      case 'tuple':
        return pushAll(a.elements, (b as typeof a).elements);
      case 'array': {
        const other = (b as typeof a).elements;
        if (a.elements.length !== other.length) return a.elements.length < other.length ? -1 : 1;
        return pushAll(a.elements, other);
      }
      case 'ref':
        return pushAll([a.value], [(b as typeof a).value]);
      case 'record': {
        const other = (b as typeof a).fields;
        return pushAll([...a.fields.values()], [...a.fields.keys()].map((name) => other.get(name) ?? UNIT));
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
        return a.value === undefined ? 0 : pushAll([a.value], [other.value!]);
      }
      case 'fun': case 'builtin':
        return this.raise('Invalid_argument', { tag: 'string', value: 'compare: functional value' });
      default:
        return a === b ? 0 : 1;
    }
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
      case 'fun': return [...new Array(val.code.arity - val.args.length).fill("'a"), "'b"].join(' -> ');
      case 'builtin': return val.name;
      case 'ref': return `${wrap(val.value)} ref`;
      case 'array': return val.elements.length === 0 ? "'a array" : `${wrap(val.elements[0])} array`;
      case 'hashtbl': return "('a, 'b) Hashtbl.t";
      case 'record': return this.recordTypeOf(val.fields.keys())?.name ?? 'record';
      case 'constructor':
        if (val.name === 'Some' && val.value) return `${wrap(val.value)} option`;
        return this.constructorType.get(val.name) ?? 'exn';
    }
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
