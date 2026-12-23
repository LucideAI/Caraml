import { FALSE, NIL, TRUE, UNIT, listFromArray, listToArray } from './types';
import type { Callback, Value, VArray, VHashtbl, VList, VRef } from './types';
import {
  FormatError, countFormatArgs, escapeString, parseFormat, renderFormat, stringOfFloat,
} from './format';
import type { PrintfArg } from './format';

// ══════════════════════════════════════════════════════════════════════════════
// The subset of OCaml's standard library available in the browser interpreter.
//
// Values are registered under their qualified name (`List.map`), which is how
// the parser spells module accesses. Each built-in carries its OCaml type as
// its display name.
// ══════════════════════════════════════════════════════════════════════════════

/** What the standard library needs from the evaluator. */
export interface Runtime {
  print(text: string): void;
  /** Raises the OCaml exception `name`, optionally with an argument. */
  raise(name: string, arg?: Value): never;
  /** Stops with an error that OCaml's type checker would have reported. */
  fail(message: string): never;
  allocRef(value: Value): VRef;
  allocArray(elements: Value[]): VArray;
  allocHashtbl(): VHashtbl;
  display(value: Value): string;
  random(): number;
  seedRandom(seed: number): void;
  /** Seconds, for `Sys.time`. */
  clock(): number;
  compare(a: Value, b: Value, equality?: boolean): number;
  primitive(op: string, a: Value, b: Value): Value | undefined;
}

const int = (value: number): Value => ({ tag: 'int', value });
const float = (value: number): Value => ({ tag: 'float', value });
const str = (value: string): Value => ({ tag: 'string', value });
const chr = (value: string): Value => ({ tag: 'char', value });
const bool = (value: boolean): Value => (value ? TRUE : FALSE);
const pair = (a: Value, b: Value): Value => ({ tag: 'tuple', elements: [a, b] });
const some = (value: Value): Value => ({ tag: 'constructor', name: 'Some', value });
const NONE: Value = { tag: 'constructor', name: 'None' };

export interface Stdlib {
  values: Map<string, Value>;
  /** The OCaml type of every value, which is what the type checker reads. */
  types: Map<string, string>;
}

export function createStdlib(rt: Runtime): Stdlib {
  const env = new Map<string, Value>();
  const types = new Map<string, string>();
  const def = (name: string, type: string, arity: number, fn: (args: Value[]) => Value): void => {
    env.set(name, { tag: 'builtin', label: name, name: type, arity, calls: false, fn, applied: [] });
    types.set(name, type);
  };
  /** Defines a function that calls OCaml functions: `yield [f, x]` is the result of `f x`. */
  const defCalling = (name: string, type: string, arity: number, fn: (args: Value[]) => Callback): void => {
    env.set(name, { tag: 'builtin', label: name, name: type, arity, calls: true, fn, applied: [] });
    types.set(name, type);
  };
  const constant = (name: string, type: string, value: Value): void => {
    env.set(name, value);
    types.set(name, type);
  };
  const alias = (name: string, target: string): void => {
    env.set(name, env.get(target)!);
    types.set(name, types.get(target)!);
  };

  // ── Argument checks ─────────────────────────────────────────────────────
  // The type checker guarantees these; they also give TypeScript the variants.
  const mismatch = (who: string, expected: string, v: Value): never =>
    rt.fail(`Type error: ${who} expects ${expected}, but received ${rt.display(v)}`);
  const toInt = (v: Value, who: string): number => (v.tag === 'int' ? v.value : mismatch(who, 'an int', v));
  const toFloat = (v: Value, who: string): number => (v.tag === 'float' ? v.value : mismatch(who, 'a float', v));
  const toStr = (v: Value, who: string): string => (v.tag === 'string' ? v.value : mismatch(who, 'a string', v));
  const toChar = (v: Value, who: string): string => (v.tag === 'char' ? v.value : mismatch(who, 'a char', v));
  const toBool = (v: Value, who: string): boolean => (v.tag === 'bool' ? v.value : mismatch(who, 'a bool', v));
  const toList = (v: Value, who: string): Value[] =>
    (v.tag === 'cons' || v.tag === 'nil' ? listToArray(v) : mismatch(who, 'a list', v));
  const toArray = (v: Value, who: string): VArray => (v.tag === 'array' ? v : mismatch(who, 'an array', v));
  const toTable = (v: Value, who: string): VHashtbl => (v.tag === 'hashtbl' ? v : mismatch(who, 'a hash table', v));
  const toPair = (v: Value, who: string): [Value, Value] =>
    (v.tag === 'tuple' && v.elements.length === 2 ? [v.elements[0], v.elements[1]] : mismatch(who, 'a pair', v));
  const holds = (result: Value): boolean => toBool(result, 'a predicate');
  const invalidArg = (message: string): never => rt.raise('Invalid_argument', str(message));
  const failure = (message: string): never => rt.raise('Failure', str(message));

  // ── Operators as values: ( + ), ( ^ ), ( = ) ... ────────────────────────
  const operator = (op: string, type: string) =>
    def(op, type, 2, ([a, b]) => rt.primitive(op, a, b)!);
  for (const op of ['+', '-', '*', '/', 'mod', 'land', 'lor', 'lxor', 'lsl', 'lsr', 'asr']) {
    operator(op, 'int -> int -> int');
  }
  for (const op of ['+.', '-.', '*.', '/.', '**']) operator(op, 'float -> float -> float');
  for (const op of ['=', '<>', '<', '>', '<=', '>=', '==', '!=']) operator(op, "'a -> 'a -> bool");
  operator('^', 'string -> string -> string');
  operator('@', "'a list -> 'a list -> 'a list");
  operator(':=', "'a ref -> 'a -> unit");
  def('&&', 'bool -> bool -> bool', 2, ([a, b]) => bool(toBool(a, '&&') && toBool(b, '&&')));
  def('||', 'bool -> bool -> bool', 2, ([a, b]) => bool(toBool(a, '||') || toBool(b, '||')));
  def('~-', 'int -> int', 1, ([a]) => int(-toInt(a, '~-')));
  def('~-.', 'float -> float', 1, ([a]) => float(-toFloat(a, '~-.')));
  defCalling('|>', "'a -> ('a -> 'b) -> 'b", 2, function* ([x, f]) { return yield [f, x]; });
  defCalling('@@', "('a -> 'b) -> 'a -> 'b", 2, function* ([f, x]) { return yield [f, x]; });

  // ── References ──────────────────────────────────────────────────────────
  const toRef = (v: Value, who: string): VRef => (v.tag === 'ref' ? v : mismatch(who, 'a reference', v));
  def('ref', "'a -> 'a ref", 1, ([v]) => rt.allocRef(v));
  def('!', "'a ref -> 'a", 1, ([r]) => toRef(r, '!').value);
  def('incr', 'int ref -> unit', 1, ([r]) => {
    const ref = toRef(r, 'incr');
    ref.value = int(toInt(ref.value, 'incr') + 1);
    return UNIT;
  });
  def('decr', 'int ref -> unit', 1, ([r]) => {
    const ref = toRef(r, 'decr');
    ref.value = int(toInt(ref.value, 'decr') - 1);
    return UNIT;
  });

  // ── Exceptions ──────────────────────────────────────────────────────────
  def('raise', "exn -> 'a", 1, ([e]) => {
    if (e.tag !== 'constructor') return mismatch('raise', 'an exception', e);
    return rt.raise(e.name, e.value);
  });
  def('failwith', "string -> 'a", 1, ([s]) => failure(toStr(s, 'failwith')));
  def('invalid_arg', "string -> 'a", 1, ([s]) => invalidArg(toStr(s, 'invalid_arg')));
  def('exit', "int -> 'a", 1, () => rt.raise('Exit'));

  // ── Output ──────────────────────────────────────────────────────────────
  def('print_string', 'string -> unit', 1, ([s]) => (rt.print(toStr(s, 'print_string')), UNIT));
  def('print_endline', 'string -> unit', 1, ([s]) => (rt.print(toStr(s, 'print_endline') + '\n'), UNIT));
  def('print_int', 'int -> unit', 1, ([n]) => (rt.print(String(toInt(n, 'print_int'))), UNIT));
  def('print_float', 'float -> unit', 1, ([x]) => (rt.print(stringOfFloat(toFloat(x, 'print_float'))), UNIT));
  def('print_char', 'char -> unit', 1, ([c]) => (rt.print(toChar(c, 'print_char')), UNIT));
  def('print_newline', 'unit -> unit', 1, () => (rt.print('\n'), UNIT));
  alias('prerr_string', 'print_string');
  alias('prerr_endline', 'print_endline');
  alias('prerr_int', 'print_int');
  alias('prerr_newline', 'print_newline');
  def('read_line', 'unit -> string', 1, () => rt.raise('End_of_file'));
  def('read_int', 'unit -> int', 1, () => rt.raise('End_of_file'));

  /** The function behind `printf`: applied to a format, it takes the arguments the format asks for. */
  const formatter = (name: string, type: string, emit: (text: string) => Value) => ([format]: Value[]): Value => {
    const guard = <T>(run: () => T): T => {
      try {
        return run();
      } catch (e) {
        if (e instanceof FormatError) return rt.fail(e.message);
        throw e;
      }
    };
    const pieces = guard(() => parseFormat(toStr(format, name)));
    const finish = (args: Value[]) => emit(guard(() => renderFormat(pieces, args as PrintfArg[])));
    const arity = countFormatArgs(pieces);
    if (arity === 0) return finish([]);
    return { tag: 'builtin', label: name, name: type, arity, calls: false, fn: finish, applied: [] };
  };
  const printf = (name: string, type: string, emit: (text: string) => Value) =>
    def(name, type, 1, formatter(name, type, emit));
  const printText = (text: string): Value => (rt.print(text), UNIT);
  // Output channels all write to the console.
  constant('stdout', 'out_channel', { tag: 'constructor', name: '<stdout>' });
  constant('stderr', 'out_channel', { tag: 'constructor', name: '<stderr>' });
  def('flush', 'out_channel -> unit', 1, () => UNIT);
  def('flush_all', 'unit -> unit', 1, () => UNIT);
  def('output_string', 'out_channel -> string -> unit', 2, ([, s]) => (rt.print(toStr(s, 'output_string')), UNIT));
  def('Printf.fprintf', "out_channel -> ('a, out_channel, unit) format -> 'a", 2, ([, format]) =>
    formatter('Printf.fprintf', "('a, out_channel, unit) format -> 'a", printText)([format]));
  printf('Printf.printf', "('a, out_channel, unit) format -> 'a", printText);
  printf('Printf.eprintf', "('a, out_channel, unit) format -> 'a", printText);
  printf('Printf.sprintf', "('a, unit, string) format -> 'a", str);
  printf('Format.printf', "('a, formatter, unit) format -> 'a", printText);
  printf('Format.sprintf', "('a, unit, string) format -> 'a", str);

  // ── Conversions ─────────────────────────────────────────────────────────
  const parseInt_ = (s: string): number | null => {
    const text = s.replace(/_/g, '');
    if (!/^[-+]?(\d+|0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+)$/.test(text)) return null;
    const negative = text[0] === '-';
    const digits = text.replace(/^[-+]/, '');
    const value = /^0[oO]/.test(digits) ? parseInt(digits.slice(2), 8)
      : /^0[bB]/.test(digits) ? parseInt(digits.slice(2), 2)
      : Number(digits);
    return negative ? -value : value;
  };
  const parseFloat_ = (s: string): number | null => {
    const text = s.replace(/_/g, '');
    if (/^[-+]?(nan|inf|infinity)$/i.test(text)) {
      return /nan/i.test(text) ? NaN : text[0] === '-' ? -Infinity : Infinity;
    }
    return /^[-+]?(\d+\.?\d*([eE][-+]?\d+)?|\.\d+)$/.test(text) ? Number(text) : null;
  };
  def('string_of_int', 'int -> string', 1, ([n]) => str(String(toInt(n, 'string_of_int'))));
  def('string_of_float', 'float -> string', 1, ([x]) => str(stringOfFloat(toFloat(x, 'string_of_float'))));
  def('string_of_bool', 'bool -> string', 1, ([b]) => str(String(toBool(b, 'string_of_bool'))));
  def('int_of_string', 'string -> int', 1, ([s]) => int(parseInt_(toStr(s, 'int_of_string')) ?? failure('int_of_string')));
  def('int_of_string_opt', 'string -> int option', 1, ([s]) => {
    const n = parseInt_(toStr(s, 'int_of_string_opt'));
    return n === null ? NONE : some(int(n));
  });
  def('float_of_string', 'string -> float', 1, ([s]) => float(parseFloat_(toStr(s, 'float_of_string')) ?? failure('float_of_string')));
  def('float_of_string_opt', 'string -> float option', 1, ([s]) => {
    const x = parseFloat_(toStr(s, 'float_of_string_opt'));
    return x === null ? NONE : some(float(x));
  });
  def('bool_of_string', 'string -> bool', 1, ([s]) => {
    const text = toStr(s, 'bool_of_string');
    return text === 'true' ? TRUE : text === 'false' ? FALSE : invalidArg('bool_of_string');
  });
  def('int_of_float', 'float -> int', 1, ([x]) => int(Math.trunc(toFloat(x, 'int_of_float'))));
  alias('truncate', 'int_of_float');
  def('float_of_int', 'int -> float', 1, ([n]) => float(toInt(n, 'float_of_int')));
  alias('float', 'float_of_int');
  def('int_of_char', 'char -> int', 1, ([c]) => int(toChar(c, 'int_of_char').charCodeAt(0)));
  def('char_of_int', 'int -> char', 1, ([n]) => {
    const code = toInt(n, 'char_of_int');
    return code < 0 || code > 255 ? invalidArg('char_of_int') : chr(String.fromCharCode(code));
  });

  // ── Integers and floats ─────────────────────────────────────────────────
  constant('max_int', 'int', int(4611686018427387903));
  constant('min_int', 'int', int(-4611686018427387904));
  constant('max_float', 'float', float(Number.MAX_VALUE));
  constant('min_float', 'float', float(2.2250738585072014e-308));
  constant('epsilon_float', 'float', float(Number.EPSILON));
  constant('infinity', 'float', float(Infinity));
  constant('neg_infinity', 'float', float(-Infinity));
  constant('nan', 'float', float(NaN));
  constant('Float.pi', 'float', float(Math.PI));

  def('succ', 'int -> int', 1, ([n]) => int(toInt(n, 'succ') + 1));
  def('pred', 'int -> int', 1, ([n]) => int(toInt(n, 'pred') - 1));
  def('abs', 'int -> int', 1, ([n]) => int(Math.abs(toInt(n, 'abs'))));
  def('not', 'bool -> bool', 1, ([b]) => bool(!toBool(b, 'not')));
  def('compare', "'a -> 'a -> int", 2, ([a, b]) => int(rt.compare(a, b)));
  def('min', "'a -> 'a -> 'a", 2, ([a, b]) => (rt.compare(a, b) <= 0 ? a : b));
  def('max', "'a -> 'a -> 'a", 2, ([a, b]) => (rt.compare(a, b) >= 0 ? a : b));
  def('fst', "'a * 'b -> 'a", 1, ([p]) => toPair(p, 'fst')[0]);
  def('snd', "'a * 'b -> 'b", 1, ([p]) => toPair(p, 'snd')[1]);
  def('ignore', "'a -> unit", 1, () => UNIT);

  const floatFn = (name: string, fn: (x: number) => number) =>
    def(name, 'float -> float', 1, ([x]) => float(fn(toFloat(x, name))));
  floatFn('sqrt', Math.sqrt);
  floatFn('exp', Math.exp);
  floatFn('log', Math.log);
  floatFn('log10', Math.log10);
  floatFn('sin', Math.sin);
  floatFn('cos', Math.cos);
  floatFn('tan', Math.tan);
  floatFn('asin', Math.asin);
  floatFn('acos', Math.acos);
  floatFn('atan', Math.atan);
  floatFn('floor', Math.floor);
  floatFn('ceil', Math.ceil);
  floatFn('abs_float', Math.abs);
  def('atan2', 'float -> float -> float', 2, ([y, x]) => float(Math.atan2(toFloat(y, 'atan2'), toFloat(x, 'atan2'))));
  def('mod_float', 'float -> float -> float', 2, ([a, b]) => float(toFloat(a, 'mod_float') % toFloat(b, 'mod_float')));
  alias('Float.sqrt', 'sqrt');
  alias('Float.abs', 'abs_float');
  alias('Float.floor', 'floor');
  alias('Float.ceil', 'ceil');
  alias('Float.of_int', 'float_of_int');
  alias('Float.to_int', 'int_of_float');
  alias('Float.to_string', 'string_of_float');
  alias('Float.of_string', 'float_of_string');
  def('Float.round', 'float -> float', 1, ([x]) => {
    const v = toFloat(x, 'Float.round');
    return float(Math.sign(v) * Math.round(Math.abs(v)));
  });
  alias('Int.to_string', 'string_of_int');
  alias('Int.of_string', 'int_of_string_opt');
  alias('Int.to_float', 'float_of_int');
  alias('Int.of_float', 'int_of_float');
  alias('Int.abs', 'abs');
  alias('Int.succ', 'succ');
  alias('Int.pred', 'pred');
  alias('Int.add', '+');
  alias('Int.sub', '-');
  alias('Int.mul', '*');
  alias('Int.div', '/');
  alias('Int.rem', 'mod');
  for (const [module, type] of [['Int', 'int'], ['Float', 'float'], ['String', 'string'], ['Char', 'char'], ['Bool', 'bool']]) {
    def(`${module}.compare`, `${type} -> ${type} -> int`, 2, ([a, b]) => int(rt.compare(a, b)));
    def(`${module}.equal`, `${type} -> ${type} -> bool`, 2, ([a, b]) => bool(rt.compare(a, b, true) === 0));
  }
  def('Int.min', 'int -> int -> int', 2, ([a, b]) => (rt.compare(a, b) <= 0 ? a : b));
  def('Int.max', 'int -> int -> int', 2, ([a, b]) => (rt.compare(a, b) >= 0 ? a : b));
  def('Float.min', 'float -> float -> float', 2, ([a, b]) => (rt.compare(a, b) <= 0 ? a : b));
  def('Float.max', 'float -> float -> float', 2, ([a, b]) => (rt.compare(a, b) >= 0 ? a : b));
  alias('Bool.to_string', 'string_of_bool');
  alias('Bool.not', 'not');
  // ── Random and Sys ──────────────────────────────────────────────────────
  def('Random.self_init', 'unit -> unit', 1, () => UNIT);
  def('Random.init', 'int -> unit', 1, ([n]) => (rt.seedRandom(toInt(n, 'Random.init')), UNIT));
  def('Random.int', 'int -> int', 1, ([n]) => {
    const bound = toInt(n, 'Random.int');
    return bound <= 0 ? invalidArg('Random.int') : int(Math.floor(rt.random() * bound));
  });
  def('Random.float', 'float -> float', 1, ([x]) => float(rt.random() * toFloat(x, 'Random.float')));
  def('Random.bool', 'unit -> bool', 1, () => bool(rt.random() < 0.5));
  def('Sys.time', 'unit -> float', 1, () => float(rt.clock()));

  def('Fun.id', "'a -> 'a", 1, ([x]) => x);
  def('Fun.const', "'a -> 'b -> 'a", 2, ([x]) => x);
  defCalling('Fun.flip', "('a -> 'b -> 'c) -> 'b -> 'a -> 'c", 3, function* ([f, a, b]) { return yield [f, b, a]; });
  defCalling('Fun.negate', "('a -> bool) -> 'a -> bool", 2, function* ([f, x]) { return bool(!holds(yield [f, x])); });

  // ── Option ──────────────────────────────────────────────────────────────
  const optionOf = (v: Value, who: string): Value | undefined => {
    if (v.tag !== 'constructor' || (v.name !== 'Some' && v.name !== 'None')) return mismatch(who, 'an option', v);
    return v.value;
  };
  def('Option.some', "'a -> 'a option", 1, ([v]) => some(v));
  constant('Option.none', "'a option", NONE);
  def('Option.get', "'a option -> 'a", 1, ([o]) => optionOf(o, 'Option.get') ?? invalidArg('option is None'));
  def('Option.is_some', "'a option -> bool", 1, ([o]) => bool(optionOf(o, 'Option.is_some') !== undefined));
  def('Option.is_none', "'a option -> bool", 1, ([o]) => bool(optionOf(o, 'Option.is_none') === undefined));
  defCalling('Option.map', "('a -> 'b) -> 'a option -> 'b option", 2, function* ([f, o]) {
    const v = optionOf(o, 'Option.map');
    return v === undefined ? NONE : some(yield [f, v]);
  });
  defCalling('Option.bind', "'a option -> ('a -> 'b option) -> 'b option", 2, function* ([o, f]) {
    const v = optionOf(o, 'Option.bind');
    return v === undefined ? NONE : yield [f, v];
  });
  defCalling('Option.iter', "('a -> unit) -> 'a option -> unit", 2, function* ([f, o]) {
    const v = optionOf(o, 'Option.iter');
    if (v !== undefined) yield [f, v];
    return UNIT;
  });
  def('Option.join', "'a option option -> 'a option", 1, ([o]) => optionOf(o, 'Option.join') ?? NONE);
  def('Option.to_list', "'a option -> 'a list", 1, ([o]) => {
    const v = optionOf(o, 'Option.to_list');
    return v === undefined ? NIL : listFromArray([v]);
  });

  // ── List ────────────────────────────────────────────────────────────────
  const isList = (v: Value, who: string): VList => (v.tag === 'cons' || v.tag === 'nil' ? v : mismatch(who, 'a list', v));
  def('List.length', "'a list -> int", 1, ([l]) => {
    let n = 0;
    for (let cell = isList(l, 'List.length'); cell.tag === 'cons'; cell = cell.tail) n++;
    return int(n);
  });
  def('List.hd', "'a list -> 'a", 1, ([l]) => {
    const list = isList(l, 'List.hd');
    return list.tag === 'cons' ? list.head : failure('hd');
  });
  def('List.tl', "'a list -> 'a list", 1, ([l]) => {
    const list = isList(l, 'List.tl');
    return list.tag === 'cons' ? list.tail : failure('tl');
  });
  def('List.cons', "'a -> 'a list -> 'a list", 2, ([x, l]) => ({ tag: 'cons', head: x, tail: isList(l, 'List.cons') }));
  def('List.nth', "'a list -> int -> 'a", 2, ([l, n]) => {
    const index = toInt(n, 'List.nth');
    if (index < 0) return invalidArg('List.nth');
    return toList(l, 'List.nth')[index] ?? failure('nth');
  });
  def('List.nth_opt', "'a list -> int -> 'a option", 2, ([l, n]) => {
    const index = toInt(n, 'List.nth_opt');
    if (index < 0) return invalidArg('List.nth');
    const item = toList(l, 'List.nth_opt')[index];
    return item === undefined ? NONE : some(item);
  });
  def('List.rev', "'a list -> 'a list", 1, ([l]) => listFromArray(toList(l, 'List.rev').reverse()));
  def('List.append', "'a list -> 'a list -> 'a list", 2, ([a, b]) => listFromArray(toList(a, 'List.append'), isList(b, 'List.append')));
  def('List.rev_append', "'a list -> 'a list -> 'a list", 2, ([a, b]) =>
    listFromArray(toList(a, 'List.rev_append').reverse(), isList(b, 'List.rev_append')));
  def('List.concat', "'a list list -> 'a list", 1, ([l]) =>
    listFromArray(toList(l, 'List.concat').flatMap((inner) => toList(inner, 'List.concat'))));
  alias('List.flatten', 'List.concat');
  defCalling('List.init', "int -> (int -> 'a) -> 'a list", 2, function* ([n, f]) {
    const length = toInt(n, 'List.init');
    if (length < 0) return invalidArg('List.init');
    const items: Value[] = [];
    for (let i = 0; i < length; i++) items.push(yield [f, int(i)]);
    return listFromArray(items);
  });
  defCalling('List.map', "('a -> 'b) -> 'a list -> 'b list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.map')) items.push(yield [f, x]);
    return listFromArray(items);
  });
  defCalling('List.mapi', "(int -> 'a -> 'b) -> 'a list -> 'b list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.mapi')) items.push(yield [f, int(items.length), x]);
    return listFromArray(items);
  });
  defCalling('List.rev_map', "('a -> 'b) -> 'a list -> 'b list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.rev_map')) items.push(yield [f, x]);
    return listFromArray(items.reverse());
  });
  defCalling('List.concat_map', "('a -> 'b list) -> 'a list -> 'b list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.concat_map')) {
      for (const y of toList(yield [f, x], 'List.concat_map')) items.push(y);
    }
    return listFromArray(items);
  });
  defCalling('List.filter_map', "('a -> 'b option) -> 'a list -> 'b list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.filter_map')) {
      const result = optionOf(yield [f, x], 'List.filter_map');
      if (result !== undefined) items.push(result);
    }
    return listFromArray(items);
  });
  defCalling('List.iter', "('a -> unit) -> 'a list -> unit", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.iter')) yield [f, x];
    return UNIT;
  });
  defCalling('List.iteri', "(int -> 'a -> unit) -> 'a list -> unit", 2, function* ([f, l]) {
    let i = 0;
    for (const x of toList(l, 'List.iteri')) yield [f, int(i++), x];
    return UNIT;
  });
  defCalling('List.fold_left', "('acc -> 'a -> 'acc) -> 'acc -> 'a list -> 'acc", 3, function* ([f, init, l]) {
    let acc = init;
    for (const x of toList(l, 'List.fold_left')) acc = yield [f, acc, x];
    return acc;
  });
  defCalling('List.fold_right', "('a -> 'acc -> 'acc) -> 'a list -> 'acc -> 'acc", 3, function* ([f, l, init]) {
    let acc = init;
    for (const x of toList(l, 'List.fold_right').reverse()) acc = yield [f, x, acc];
    return acc;
  });
  const zip = (a: Value, b: Value, who: string): [Value, Value][] => {
    const xs = toList(a, who);
    const ys = toList(b, who);
    if (xs.length !== ys.length) return invalidArg(who);
    return xs.map((x, i) => [x, ys[i]]);
  };
  defCalling('List.map2', "('a -> 'b -> 'c) -> 'a list -> 'b list -> 'c list", 3, function* ([f, a, b]) {
    const items: Value[] = [];
    for (const [x, y] of zip(a, b, 'List.map2')) items.push(yield [f, x, y]);
    return listFromArray(items);
  });
  defCalling('List.iter2', "('a -> 'b -> unit) -> 'a list -> 'b list -> unit", 3, function* ([f, a, b]) {
    for (const [x, y] of zip(a, b, 'List.iter2')) yield [f, x, y];
    return UNIT;
  });
  defCalling('List.fold_left2', "('acc -> 'a -> 'b -> 'acc) -> 'acc -> 'a list -> 'b list -> 'acc", 4, function* ([f, init, a, b]) {
    let acc = init;
    for (const [x, y] of zip(a, b, 'List.fold_left2')) acc = yield [f, acc, x, y];
    return acc;
  });
  defCalling('List.for_all2', "('a -> 'b -> bool) -> 'a list -> 'b list -> bool", 3, function* ([f, a, b]) {
    for (const [x, y] of zip(a, b, 'List.for_all2')) if (!holds(yield [f, x, y])) return FALSE;
    return TRUE;
  });
  defCalling('List.exists2', "('a -> 'b -> bool) -> 'a list -> 'b list -> bool", 3, function* ([f, a, b]) {
    for (const [x, y] of zip(a, b, 'List.exists2')) if (holds(yield [f, x, y])) return TRUE;
    return FALSE;
  });
  def('List.combine', "'a list -> 'b list -> ('a * 'b) list", 2, ([a, b]) =>
    listFromArray(zip(a, b, 'List.combine').map(([x, y]) => pair(x, y))));
  def('List.split', "('a * 'b) list -> 'a list * 'b list", 1, ([l]) => {
    const pairs = toList(l, 'List.split').map((p) => toPair(p, 'List.split'));
    return pair(listFromArray(pairs.map((p) => p[0])), listFromArray(pairs.map((p) => p[1])));
  });
  defCalling('List.filter', "('a -> bool) -> 'a list -> 'a list", 2, function* ([f, l]) {
    const items: Value[] = [];
    for (const x of toList(l, 'List.filter')) if (holds(yield [f, x])) items.push(x);
    return listFromArray(items);
  });
  alias('List.find_all', 'List.filter');
  defCalling('List.partition', "('a -> bool) -> 'a list -> 'a list * 'a list", 2, function* ([f, l]) {
    const yes: Value[] = [];
    const no: Value[] = [];
    for (const x of toList(l, 'List.partition')) (holds(yield [f, x]) ? yes : no).push(x);
    return pair(listFromArray(yes), listFromArray(no));
  });
  defCalling('List.find', "('a -> bool) -> 'a list -> 'a", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.find')) if (holds(yield [f, x])) return x;
    return rt.raise('Not_found');
  });
  defCalling('List.find_opt', "('a -> bool) -> 'a list -> 'a option", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.find_opt')) if (holds(yield [f, x])) return some(x);
    return NONE;
  });
  defCalling('List.find_map', "('a -> 'b option) -> 'a list -> 'b option", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.find_map')) {
      const result = yield [f, x];
      if (optionOf(result, 'List.find_map') !== undefined) return result;
    }
    return NONE;
  });
  def('List.is_empty', "'a list -> bool", 1, ([l]) => bool(isList(l, 'List.is_empty').tag === 'nil'));
  defCalling('List.exists', "('a -> bool) -> 'a list -> bool", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.exists')) if (holds(yield [f, x])) return TRUE;
    return FALSE;
  });
  defCalling('List.for_all', "('a -> bool) -> 'a list -> bool", 2, function* ([f, l]) {
    for (const x of toList(l, 'List.for_all')) if (!holds(yield [f, x])) return FALSE;
    return TRUE;
  });
  def('List.mem', "'a -> 'a list -> bool", 2, ([x, l]) => bool(toList(l, 'List.mem').some((y) => rt.compare(x, y, true) === 0)));
  const lookup = (key: Value, l: Value, who: string): Value | undefined =>
    toList(l, who).map((p) => toPair(p, who)).find(([k]) => rt.compare(key, k, true) === 0)?.[1];
  def('List.assoc', "'a -> ('a * 'b) list -> 'b", 2, ([k, l]) => lookup(k, l, 'List.assoc') ?? rt.raise('Not_found'));
  def('List.assoc_opt', "'a -> ('a * 'b) list -> 'b option", 2, ([k, l]) => {
    const found = lookup(k, l, 'List.assoc_opt');
    return found === undefined ? NONE : some(found);
  });
  def('List.mem_assoc', "'a -> ('a * 'b) list -> bool", 2, ([k, l]) => bool(lookup(k, l, 'List.mem_assoc') !== undefined));
  def('List.remove_assoc', "'a -> ('a * 'b) list -> ('a * 'b) list", 2, ([k, l]) => {
    const items = toList(l, 'List.remove_assoc');
    const index = items.findIndex((p) => rt.compare(k, toPair(p, 'List.remove_assoc')[0], true) === 0);
    if (index >= 0) items.splice(index, 1);
    return listFromArray(items);
  });
  /** A stable merge sort, whose comparisons are calls to the OCaml function `cmp`. */
  function* sorted(cmp: Value, items: Value[], who: string): Generator<[Value, ...Value[]], Value[], Value> {
    if (items.length < 2) return items;
    const middle = items.length >> 1;
    const left = yield* sorted(cmp, items.slice(0, middle), who);
    const right = yield* sorted(cmp, items.slice(middle), who);
    const result: Value[] = [];
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      result.push(toInt(yield [cmp, left[i], right[j]], who) <= 0 ? left[i++] : right[j++]);
    }
    while (i < left.length) result.push(left[i++]);
    while (j < right.length) result.push(right[j++]);
    return result;
  }
  defCalling('List.sort', "('a -> 'a -> int) -> 'a list -> 'a list", 2, function* ([cmp, l]) {
    return listFromArray(yield* sorted(cmp, toList(l, 'List.sort'), 'List.sort'));
  });
  alias('List.stable_sort', 'List.sort');
  alias('List.fast_sort', 'List.sort');
  defCalling('List.sort_uniq', "('a -> 'a -> int) -> 'a list -> 'a list", 2, function* ([cmp, l]) {
    const items: Value[] = [];
    for (const x of yield* sorted(cmp, toList(l, 'List.sort_uniq'), 'List.sort_uniq')) {
      if (items.length === 0 || toInt(yield [cmp, items[items.length - 1], x], 'List.sort_uniq') !== 0) items.push(x);
    }
    return listFromArray(items);
  });

  // ── String and Char ─────────────────────────────────────────────────────
  def('String.length', 'string -> int', 1, ([s]) => int(toStr(s, 'String.length').length));
  def('String.get', 'string -> int -> char', 2, ([s, i]) => {
    const text = toStr(s, 'String.get');
    const index = toInt(i, 'String.get');
    return index < 0 || index >= text.length ? invalidArg('index out of bounds') : chr(text[index]);
  });
  def('String.sub', 'string -> int -> int -> string', 3, ([s, start, len]) => {
    const text = toStr(s, 'String.sub');
    const from = toInt(start, 'String.sub');
    const length = toInt(len, 'String.sub');
    if (from < 0 || length < 0 || from + length > text.length) return invalidArg('String.sub / Bytes.sub');
    return str(text.substring(from, from + length));
  });
  def('String.make', 'int -> char -> string', 2, ([n, c]) => {
    const length = toInt(n, 'String.make');
    return length < 0 ? invalidArg('String.make') : str(toChar(c, 'String.make').repeat(length));
  });
  defCalling('String.init', 'int -> (int -> char) -> string', 2, function* ([n, f]) {
    const length = toInt(n, 'String.init');
    if (length < 0) return invalidArg('String.init');
    let text = '';
    for (let i = 0; i < length; i++) text += toChar(yield [f, int(i)], 'String.init');
    return str(text);
  });
  def('String.concat', 'string -> string list -> string', 2, ([sep, l]) =>
    str(toList(l, 'String.concat').map((s) => toStr(s, 'String.concat')).join(toStr(sep, 'String.concat'))));
  def('String.cat', 'string -> string -> string', 2, ([a, b]) => str(toStr(a, 'String.cat') + toStr(b, 'String.cat')));
  const stringFn = (name: string, fn: (s: string) => string) =>
    def(name, 'string -> string', 1, ([s]) => str(fn(toStr(s, name))));
  stringFn('String.uppercase_ascii', (s) => s.toUpperCase());
  stringFn('String.lowercase_ascii', (s) => s.toLowerCase());
  stringFn('String.capitalize_ascii', (s) => s.charAt(0).toUpperCase() + s.slice(1));
  stringFn('String.uncapitalize_ascii', (s) => s.charAt(0).toLowerCase() + s.slice(1));
  stringFn('String.trim', (s) => s.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, ''));
  stringFn('String.escaped', (s) => escapeString(s));
  def('String.contains', 'string -> char -> bool', 2, ([s, c]) =>
    bool(toStr(s, 'String.contains').includes(toChar(c, 'String.contains'))));
  def('String.index', 'string -> char -> int', 2, ([s, c]) => {
    const index = toStr(s, 'String.index').indexOf(toChar(c, 'String.index'));
    return index < 0 ? rt.raise('Not_found') : int(index);
  });
  def('String.index_opt', 'string -> char -> int option', 2, ([s, c]) => {
    const index = toStr(s, 'String.index_opt').indexOf(toChar(c, 'String.index_opt'));
    return index < 0 ? NONE : some(int(index));
  });
  def('String.rindex', 'string -> char -> int', 2, ([s, c]) => {
    const index = toStr(s, 'String.rindex').lastIndexOf(toChar(c, 'String.rindex'));
    return index < 0 ? rt.raise('Not_found') : int(index);
  });
  def('String.split_on_char', 'char -> string -> string list', 2, ([c, s]) =>
    listFromArray(toStr(s, 'String.split_on_char').split(toChar(c, 'String.split_on_char')).map(str)));
  defCalling('String.iter', '(char -> unit) -> string -> unit', 2, function* ([f, s]) {
    for (const c of toStr(s, 'String.iter')) yield [f, chr(c)];
    return UNIT;
  });
  defCalling('String.iteri', '(int -> char -> unit) -> string -> unit', 2, function* ([f, s]) {
    let i = 0;
    for (const c of toStr(s, 'String.iteri')) yield [f, int(i++), chr(c)];
    return UNIT;
  });
  defCalling('String.map', '(char -> char) -> string -> string', 2, function* ([f, s]) {
    let text = '';
    for (const c of toStr(s, 'String.map')) text += toChar(yield [f, chr(c)], 'String.map');
    return str(text);
  });
  defCalling('String.for_all', '(char -> bool) -> string -> bool', 2, function* ([f, s]) {
    for (const c of toStr(s, 'String.for_all')) if (!holds(yield [f, chr(c)])) return FALSE;
    return TRUE;
  });
  defCalling('String.exists', '(char -> bool) -> string -> bool', 2, function* ([f, s]) {
    for (const c of toStr(s, 'String.exists')) if (holds(yield [f, chr(c)])) return TRUE;
    return FALSE;
  });
  def('String.to_list', 'string -> char list', 1, ([s]) => listFromArray(Array.from(toStr(s, 'String.to_list'), chr)));

  def('Char.code', 'char -> int', 1, ([c]) => int(toChar(c, 'Char.code').charCodeAt(0)));
  def('Char.chr', 'int -> char', 1, ([n]) => {
    const code = toInt(n, 'Char.chr');
    return code < 0 || code > 255 ? invalidArg('Char.chr') : chr(String.fromCharCode(code));
  });
  def('Char.uppercase_ascii', 'char -> char', 1, ([c]) => chr(toChar(c, 'Char.uppercase_ascii').toUpperCase()));
  def('Char.lowercase_ascii', 'char -> char', 1, ([c]) => chr(toChar(c, 'Char.lowercase_ascii').toLowerCase()));
  def('Char.escaped', 'char -> string', 1, ([c]) => str(escapeString(toChar(c, 'Char.escaped'), "'")));

  // ── Array ───────────────────────────────────────────────────────────────
  const checkIndex = (array: VArray, i: Value, who: string): number => {
    const index = toInt(i, who);
    return index < 0 || index >= array.elements.length ? invalidArg('index out of bounds') : index;
  };
  def('Array.length', "'a array -> int", 1, ([a]) => int(toArray(a, 'Array.length').elements.length));
  def('Array.get', "'a array -> int -> 'a", 2, ([a, i]) => {
    const array = toArray(a, 'Array.get');
    return array.elements[checkIndex(array, i, 'Array.get')];
  });
  def('Array.set', "'a array -> int -> 'a -> unit", 3, ([a, i, v]) => {
    const array = toArray(a, 'Array.set');
    array.elements[checkIndex(array, i, 'Array.set')] = v;
    return UNIT;
  });
  def('Array.make', "int -> 'a -> 'a array", 2, ([n, v]) => {
    const length = toInt(n, 'Array.make');
    return length < 0 ? invalidArg('Array.make') : rt.allocArray(new Array<Value>(length).fill(v));
  });
  alias('Array.create', 'Array.make');
  defCalling('Array.init', "int -> (int -> 'a) -> 'a array", 2, function* ([n, f]) {
    const length = toInt(n, 'Array.init');
    if (length < 0) return invalidArg('Array.init');
    const items: Value[] = [];
    for (let i = 0; i < length; i++) items.push(yield [f, int(i)]);
    return rt.allocArray(items);
  });
  def('Array.make_matrix', "int -> int -> 'a -> 'a array array", 3, ([rows, cols, v]) => {
    const r = toInt(rows, 'Array.make_matrix');
    const c = toInt(cols, 'Array.make_matrix');
    if (r < 0 || c < 0) return invalidArg('Array.make_matrix');
    const matrix: Value[] = [];
    for (let i = 0; i < r; i++) matrix.push(rt.allocArray(new Array<Value>(c).fill(v)));
    return rt.allocArray(matrix);
  });
  def('Array.of_list', "'a list -> 'a array", 1, ([l]) => rt.allocArray(toList(l, 'Array.of_list')));
  def('Array.to_list', "'a array -> 'a list", 1, ([a]) => listFromArray(toArray(a, 'Array.to_list').elements));
  def('Array.copy', "'a array -> 'a array", 1, ([a]) => rt.allocArray([...toArray(a, 'Array.copy').elements]));
  def('Array.append', "'a array -> 'a array -> 'a array", 2, ([a, b]) =>
    rt.allocArray([...toArray(a, 'Array.append').elements, ...toArray(b, 'Array.append').elements]));
  def('Array.concat', "'a array list -> 'a array", 1, ([l]) =>
    rt.allocArray(toList(l, 'Array.concat').flatMap((a) => toArray(a, 'Array.concat').elements)));
  def('Array.sub', "'a array -> int -> int -> 'a array", 3, ([a, start, len]) => {
    const items = toArray(a, 'Array.sub').elements;
    const from = toInt(start, 'Array.sub');
    const length = toInt(len, 'Array.sub');
    if (from < 0 || length < 0 || from + length > items.length) return invalidArg('Array.sub');
    return rt.allocArray(items.slice(from, from + length));
  });
  def('Array.fill', "'a array -> int -> int -> 'a -> unit", 4, ([a, start, len, v]) => {
    const items = toArray(a, 'Array.fill').elements;
    const from = toInt(start, 'Array.fill');
    const length = toInt(len, 'Array.fill');
    if (from < 0 || length < 0 || from + length > items.length) return invalidArg('Array.fill');
    items.fill(v, from, from + length);
    return UNIT;
  });
  def('Array.blit', "'a array -> int -> 'a array -> int -> int -> unit", 5, ([src, srcPos, dst, dstPos, len]) => {
    const from = toArray(src, 'Array.blit').elements;
    const to = toArray(dst, 'Array.blit').elements;
    const s = toInt(srcPos, 'Array.blit');
    const d = toInt(dstPos, 'Array.blit');
    const n = toInt(len, 'Array.blit');
    if (n < 0 || s < 0 || d < 0 || s + n > from.length || d + n > to.length) return invalidArg('Array.blit');
    const chunk = from.slice(s, s + n);
    for (let i = 0; i < n; i++) to[d + i] = chunk[i];
    return UNIT;
  });
  defCalling('Array.iter', "('a -> unit) -> 'a array -> unit", 2, function* ([f, a]) {
    for (const x of [...toArray(a, 'Array.iter').elements]) yield [f, x];
    return UNIT;
  });
  defCalling('Array.iteri', "(int -> 'a -> unit) -> 'a array -> unit", 2, function* ([f, a]) {
    let i = 0;
    for (const x of [...toArray(a, 'Array.iteri').elements]) yield [f, int(i++), x];
    return UNIT;
  });
  defCalling('Array.map', "('a -> 'b) -> 'a array -> 'b array", 2, function* ([f, a]) {
    const items: Value[] = [];
    for (const x of toArray(a, 'Array.map').elements) items.push(yield [f, x]);
    return rt.allocArray(items);
  });
  defCalling('Array.mapi', "(int -> 'a -> 'b) -> 'a array -> 'b array", 2, function* ([f, a]) {
    const items: Value[] = [];
    for (const x of toArray(a, 'Array.mapi').elements) items.push(yield [f, int(items.length), x]);
    return rt.allocArray(items);
  });
  defCalling('Array.fold_left', "('acc -> 'a -> 'acc) -> 'acc -> 'a array -> 'acc", 3, function* ([f, init, a]) {
    let acc = init;
    for (const x of toArray(a, 'Array.fold_left').elements) acc = yield [f, acc, x];
    return acc;
  });
  defCalling('Array.fold_right', "('a -> 'acc -> 'acc) -> 'a array -> 'acc -> 'acc", 3, function* ([f, a, init]) {
    const { elements } = toArray(a, 'Array.fold_right');
    let acc = init;
    for (let i = elements.length - 1; i >= 0; i--) acc = yield [f, elements[i], acc];
    return acc;
  });
  defCalling('Array.exists', "('a -> bool) -> 'a array -> bool", 2, function* ([f, a]) {
    for (const x of toArray(a, 'Array.exists').elements) if (holds(yield [f, x])) return TRUE;
    return FALSE;
  });
  defCalling('Array.for_all', "('a -> bool) -> 'a array -> bool", 2, function* ([f, a]) {
    for (const x of toArray(a, 'Array.for_all').elements) if (!holds(yield [f, x])) return FALSE;
    return TRUE;
  });
  def('Array.mem', "'a -> 'a array -> bool", 2, ([x, a]) =>
    bool(toArray(a, 'Array.mem').elements.some((y) => rt.compare(x, y, true) === 0)));
  defCalling('Array.sort', "('a -> 'a -> int) -> 'a array -> unit", 2, function* ([cmp, a]) {
    const { elements } = toArray(a, 'Array.sort');
    const result = yield* sorted(cmp, [...elements], 'Array.sort');
    for (let i = 0; i < result.length; i++) elements[i] = result[i];
    return UNIT;
  });
  alias('Array.stable_sort', 'Array.sort');

  // ── Buffer, Queue, Stack ────────────────────────────────────────────────
  // Backed by a reference (Buffer) or an array (Queue, Stack) until these get
  // abstract types of their own.
  def('Buffer.create', 'int -> Buffer.t', 1, () => rt.allocRef(str('')));
  const append = (name: string, type: string, text: (v: Value) => string) =>
    def(name, type, 2, ([b, v]) => {
      const buffer = toRef(b, name);
      buffer.value = str(toStr(buffer.value, name) + text(v));
      return UNIT;
    });
  append('Buffer.add_string', 'Buffer.t -> string -> unit', (v) => toStr(v, 'Buffer.add_string'));
  append('Buffer.add_char', 'Buffer.t -> char -> unit', (v) => toChar(v, 'Buffer.add_char'));
  def('Buffer.contents', 'Buffer.t -> string', 1, ([b]) => str(toStr(toRef(b, 'Buffer.contents').value, 'Buffer.contents')));
  def('Buffer.length', 'Buffer.t -> int', 1, ([b]) => int(toStr(toRef(b, 'Buffer.length').value, 'Buffer.length').length));
  def('Buffer.clear', 'Buffer.t -> unit', 1, ([b]) => ((toRef(b, 'Buffer.clear').value = str('')), UNIT));

  for (const [module, takeLast] of [['Queue', false], ['Stack', true]] as const) {
    const t = `'a ${module}.t`;
    const items = (v: Value, who: string) => toArray(v, `${module}.${who}`).elements;
    const peek = (v: Value, who: string): Value => {
      const elements = items(v, who);
      return elements.length === 0 ? rt.raise('Empty') : elements[takeLast ? elements.length - 1 : 0];
    };
    const take = (v: Value, who: string): Value => {
      const elements = items(v, who);
      if (elements.length === 0) return rt.raise('Empty');
      return (takeLast ? elements.pop() : elements.shift())!;
    };
    def(`${module}.create`, `unit -> ${t}`, 1, () => rt.allocArray([]));
    def(`${module}.push`, `'a -> ${t} -> unit`, 2, ([x, q]) => (items(q, 'push').push(x), UNIT));
    def(`${module}.pop`, `${t} -> 'a`, 1, ([q]) => take(q, 'pop'));
    def(`${module}.top`, `${t} -> 'a`, 1, ([q]) => peek(q, 'top'));
    def(`${module}.is_empty`, `${t} -> bool`, 1, ([q]) => bool(items(q, 'is_empty').length === 0));
    def(`${module}.length`, `${t} -> int`, 1, ([q]) => int(items(q, 'length').length));
    def(`${module}.clear`, `${t} -> unit`, 1, ([q]) => ((items(q, 'clear').length = 0), UNIT));
    defCalling(`${module}.iter`, `('a -> unit) -> ${t} -> unit`, 2, function* ([f, q]) {
      const elements = [...items(q, 'iter')];
      for (const x of takeLast ? elements.reverse() : elements) yield [f, x];
      return UNIT;
    });
  }
  alias('Queue.add', 'Queue.push');
  alias('Queue.take', 'Queue.pop');
  alias('Queue.peek', 'Queue.top');

  // ── Hashtbl ─────────────────────────────────────────────────────────────
  const hashKey = (key: Value): string => `${key.tag}:${rt.display(key)}`;
  def('Hashtbl.create', "int -> ('a, 'b) Hashtbl.t", 1, () => rt.allocHashtbl());
  def('Hashtbl.add', "('a, 'b) Hashtbl.t -> 'a -> 'b -> unit", 3, ([h, k, v]) => {
    const table = toTable(h, 'Hashtbl.add').table;
    const entry = table.get(hashKey(k));
    if (entry) entry.values.push(v);
    else table.set(hashKey(k), { key: k, values: [v] });
    return UNIT;
  });
  def('Hashtbl.replace', "('a, 'b) Hashtbl.t -> 'a -> 'b -> unit", 3, ([h, k, v]) => {
    const table = toTable(h, 'Hashtbl.replace').table;
    const entry = table.get(hashKey(k));
    if (entry) entry.values[entry.values.length - 1] = v;
    else table.set(hashKey(k), { key: k, values: [v] });
    return UNIT;
  });
  const find = (h: Value, k: Value, who: string): Value | undefined => {
    const entry = toTable(h, who).table.get(hashKey(k));
    return entry ? entry.values[entry.values.length - 1] : undefined;
  };
  def('Hashtbl.find', "('a, 'b) Hashtbl.t -> 'a -> 'b", 2, ([h, k]) => find(h, k, 'Hashtbl.find') ?? rt.raise('Not_found'));
  def('Hashtbl.find_opt', "('a, 'b) Hashtbl.t -> 'a -> 'b option", 2, ([h, k]) => {
    const found = find(h, k, 'Hashtbl.find_opt');
    return found === undefined ? NONE : some(found);
  });
  def('Hashtbl.mem', "('a, 'b) Hashtbl.t -> 'a -> bool", 2, ([h, k]) => bool(find(h, k, 'Hashtbl.mem') !== undefined));
  def('Hashtbl.remove', "('a, 'b) Hashtbl.t -> 'a -> unit", 2, ([h, k]) => {
    const table = toTable(h, 'Hashtbl.remove').table;
    const entry = table.get(hashKey(k));
    if (entry) {
      entry.values.pop();
      if (entry.values.length === 0) table.delete(hashKey(k));
    }
    return UNIT;
  });
  def('Hashtbl.length', "('a, 'b) Hashtbl.t -> int", 1, ([h]) => {
    let count = 0;
    for (const entry of toTable(h, 'Hashtbl.length').table.values()) count += entry.values.length;
    return int(count);
  });
  def('Hashtbl.clear', "('a, 'b) Hashtbl.t -> unit", 1, ([h]) => (toTable(h, 'Hashtbl.clear').table.clear(), UNIT));
  alias('Hashtbl.reset', 'Hashtbl.clear');
  const bindings = (h: Value, who: string): [Value, Value][] => {
    const result: [Value, Value][] = [];
    for (const entry of toTable(h, who).table.values()) {
      for (let i = entry.values.length - 1; i >= 0; i--) result.push([entry.key, entry.values[i]]);
    }
    return result;
  };
  defCalling('Hashtbl.iter', "('a -> 'b -> unit) -> ('a, 'b) Hashtbl.t -> unit", 2, function* ([f, h]) {
    for (const [k, v] of bindings(h, 'Hashtbl.iter')) yield [f, k, v];
    return UNIT;
  });
  defCalling('Hashtbl.fold', "('a -> 'b -> 'acc -> 'acc) -> ('a, 'b) Hashtbl.t -> 'acc -> 'acc", 3, function* ([f, h, init]) {
    let acc = init;
    for (const [k, v] of bindings(h, 'Hashtbl.fold')) acc = yield [f, k, v, acc];
    return acc;
  });

  return { values: env, types };
}

let cachedSignatures: Map<string, string> | null = null;

/** The OCaml type of every standard-library binding, by qualified name. */
export function stdlibSignatures(): Map<string, string> {
  if (!cachedSignatures) {
    const unused = (): never => { throw new Error('The standard library is not running'); };
    cachedSignatures = createStdlib({
      print: unused, raise: unused, fail: unused, allocRef: unused, allocArray: unused, allocHashtbl: unused,
      display: unused, compare: unused, primitive: unused, random: unused, seedRandom: unused, clock: unused,
    }).types;
  }
  return cachedSignatures;
}
