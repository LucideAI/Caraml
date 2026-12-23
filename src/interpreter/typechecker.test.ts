import { describe, expect, it } from 'vitest';
import { analyze, interpret } from './index';
import { checkMatch, WILD } from './exhaustiveness';
import type { Family, Pat } from './exhaustiveness';

/** The type inferred for each top-level value, as `name : type`. */
function types(source: string): string[] {
  const result = interpret(source);
  expect(result.errors).toEqual([]);
  return result.values
    .filter((v) => v.type !== 'type' && v.type !== 'exception')
    .map((v) => `${v.name} : ${v.type}`);
}

/** The type of the last top-level value. */
function typeOf(source: string): string {
  const all = types(source);
  return all[all.length - 1].replace(/^.*? : /, '');
}

function typeError(source: string): { line: number; column: number; message: string } {
  const { errors } = analyze(source);
  expect(errors).toHaveLength(1);
  const { line, column, message } = errors[0];
  return { line, column, message: message.replace(/^Error: /, '') };
}

function warnings(source: string): string[] {
  const analysis = analyze(source);
  expect(analysis.errors).toEqual([]);
  return analysis.warnings.map((w) => `${w.line}:${w.column} ${w.message}`);
}

describe('type inference', () => {
  it.each([
    ['let x = 1 + 2', 'int'],
    ['let x = 1.5 *. 2.', 'float'],
    ['let x = "a" ^ "b"', 'string'],
    ['let x = (1, "a", true, \'c\', ())', 'int * string * bool * char * unit'],
    ['let x = [1; 2]', 'int list'],
    ['let x = [| 1.; 2. |]', 'float array'],
    ['let x = Some [None]', "'a option list option"],
    ['let f x = x + 1', 'int -> int'],
    ['let f x y = x ^ y', 'string -> string -> string'],
    ['let f (a, b) = a +. b', 'float * float -> float'],
    ['let f = fun x -> fun y -> x && y', 'bool -> bool -> bool'],
    ['let f g x = g (g x)', "('a -> 'a) -> 'a -> 'a"],
    ['let f x = if x then 1 else 2', 'bool -> int'],
    ['let f l = List.map (fun x -> x * 2) l', 'int list -> int list'],
    ['let f = List.fold_left (fun acc x -> acc + String.length x) 0', 'string list -> int'],
    ['let rec fact n = if n <= 1 then 1 else n * fact (n - 1)', 'int -> int'],
    ['let f r = !r + 1', 'int ref -> int'],
    ['let f a i = a.(i) <- a.(i) + 1', 'int array -> int -> unit'],
    ['let f s i = s.[i]', 'string -> int -> char'],
    ['let f x = (x : int)', 'int -> int'],
    ['let f (x : \'a) (y : \'a) = (x, y)', "'a -> 'a -> 'a * 'a"],
    ['let f () = raise Not_found', "unit -> 'a"],
    ['let f x = try int_of_string x with Failure _ -> 0', 'string -> int'],
    ['let f x = assert (x > 0); x', 'int -> int'],
    ['let f x = match x with [] -> None | y :: _ -> Some y', "'a list -> 'a option"],
    ['let f n = for i = 1 to n do print_int i done', 'int -> unit'],
    ['let f = function (0, s) -> s | (_, s) -> s ^ "!"', 'int * string -> string'],
  ])('%s', (source, expected) => {
    expect(typeOf(source)).toBe(expected);
  });

  it('generalizes let-bound functions and instantiates each use', () => {
    expect(types(`
      let id x = x
      let pair = (id 1, id "a")
      let compose f g x = f (g x)
      let twice = compose id id
    `)).toEqual([
      "id : 'a -> 'a",
      'pair : int * string',
      "compose : ('a -> 'b) -> ('c -> 'a) -> 'c -> 'b",
      "twice : '_weak1 -> '_weak1",
    ]);
  });

  it('keeps function parameters monomorphic', () => {
    expect(typeError('let f g = (g 1, g "a")').message)
      .toBe('This expression has type string but an expression was expected of type int');
  });

  it('types mutually recursive functions', () => {
    expect(types(`
      let rec even n = n = 0 || odd (n - 1)
      and odd n = n <> 0 && even (n - 1)
    `)).toEqual(['even : int -> bool', 'odd : int -> bool']);
  });

  it('names type variables left to right', () => {
    expect(typeOf('let f a b c = (c, b, a)')).toBe("'a -> 'b -> 'c -> 'c * 'b * 'a");
    expect(typeOf('let f g (a, b) = g b a')).toBe("('a -> 'b -> 'c) -> 'b * 'a -> 'c");
  });
});

describe('value restriction', () => {
  it('does not generalize the result of an application', () => {
    expect(types('let r = ref []\nlet f = List.map (fun x -> x)')).toEqual([
      "r : '_weak1 list ref",
      "f : '_weak2 list -> '_weak2 list",
    ]);
  });

  it('refines a weak variable at its first use and rejects a second type', () => {
    expect(types('let r = ref []\nlet () = r := [1]')).toEqual(['r : int list ref']);
    expect(typeError('let r = ref []\nlet () = r := [1]\nlet () = r := ["a"]')).toEqual({
      line: 3,
      column: 15,
      message: 'This expression has type string list but an expression was expected of type int list. '
        + 'Type string is not compatible with type int',
    });
  });

  it('generalizes variables that only occur in covariant positions', () => {
    expect(types(`
      type 'a cell = { mutable content : 'a }
      type 'a box = Box of 'a
      type 'a consumer = Consumer of ('a -> unit)
      let id x = x
      let a = List.rev []
      let b = id None
      let c = id (Box [])
      let d = id { content = [] }
      let e = id (Consumer ignore)
      let f = (List.rev [], ref [])
    `)).toEqual([
      "id : 'a -> 'a",
      "a : 'a list",
      "b : 'a option",
      "c : 'a list box",
      "d : '_weak1 list cell",
      "e : '_weak2 consumer",
      "f : 'a list * '_weak3 list ref",
    ]);
  });

  it('lets functions that allocate stay polymorphic', () => {
    expect(typeOf('let make () = ref []')).toBe("unit -> 'a list ref");
  });
});

describe('data types', () => {
  it('types constructors, including polymorphic and recursive ones', () => {
    expect(types(`
      type 'a tree = Leaf | Node of 'a tree * 'a * 'a tree
      type ('a, 'b) either = Left of 'a | Right of 'b
      let t = Node (Leaf, 1, Leaf)
      let rec size = function Leaf -> 0 | Node (l, _, r) -> size l + 1 + size r
      let partition l = (List.filter_map (function Left a -> Some a | Right _ -> None) l,
                         List.filter_map (function Right b -> Some b | Left _ -> None) l)
    `)).toEqual([
      't : int tree',
      "size : 'a tree -> int",
      "partition : ('a, 'b) either list -> 'a list * 'b list",
    ]);
  });

  it('types records, field access and updates', () => {
    expect(types(`
      type point = { x : float; y : float }
      type 'a tagged = { tag : string; mutable value : 'a }
      let origin = { x = 0.; y = 0. }
      let move p dx = { p with x = p.x +. dx }
      let set t v = t.value <- v
      let tag_of { tag; _ } = tag
    `)).toEqual([
      'origin : point',
      'move : point -> float -> point',
      "set : 'a tagged -> 'a -> unit",
      "tag_of : 'a tagged -> string",
    ]);
  });

  it('picks the record type from the type of the expression when it is known', () => {
    expect(types(`
      type a = { name : string; size : int }
      type b = { name : string; weight : float }
      let first (v : a) = v.name
      let last v = v.name
    `)).toEqual(['first : a -> string', 'last : b -> string']);
  });

  it('expands type abbreviations', () => {
    expect(types(`
      type 'a pair = 'a * 'a
      type name = string
      let swap ((a, b) : int pair) : int pair = (b, a)
      let greet (n : name) = "hi " ^ n
    `)).toEqual(['swap : int * int -> int * int', 'greet : string -> string']);
  });

  it('types exceptions and handlers', () => {
    expect(types(`
      exception Parse_error of string * int
      let parse s = if s = "" then raise (Parse_error ("empty", 0)) else String.length s
      let safe s = try Ok (parse s) with Parse_error (msg, _) -> Error msg
    `)).toEqual(['parse : string -> int', 'safe : string -> (int, string) result']);
  });

  it('gives a redefined type a distinct identity', () => {
    expect(typeError('type t = A\nlet a = A\ntype t = B\nlet l = [a; B]').message)
      .toBe('This expression has type t/2 but an expression was expected of type t');
  });
});

describe('modules', () => {
  it('qualifies the names and types defined in a module', () => {
    expect(types(`
      module Stack = struct
        type 'a t = 'a list
        type item = Item of int
        let empty = []
        let push x s = x :: s
        let wrap n = Item n
      end
      let s = Stack.push 1 Stack.empty
      let i = Stack.wrap 2
      let total = List.(fold_left ( + ) 0 [1; 2])
      open Stack
      let p = push
    `).filter((line) => !line.startsWith('Stack'))).toEqual([
      's : int list',
      'i : Stack.item',
      'total : int',
      "p : 'a -> 'a list -> 'a list",
    ]);
  });

  it('reports unbound modules and values', () => {
    expect(typeError('let x = Nope.f 1').message).toBe('Unbound module Nope');
    expect(typeError('let x = List.nope').message).toBe('Unbound value List.nope');
    expect(typeError('open Nope').message).toBe('Unbound module Nope');
  });
});

describe('Printf formats', () => {
  it('derives the type of a format string from its conversions', () => {
    expect(typeOf('let f = Printf.sprintf "%d-%s-%.2f-%c-%b"')).toBe('int -> string -> float -> char -> bool -> string');
    expect(typeOf('let f = Printf.printf "no conversion\\n"')).toBe('unit');
    expect(typeOf('let f x = List.iter (Printf.printf "%d ") x')).toBe('int list -> unit');
  });

  it('checks the arguments against the format', () => {
    expect(typeError('let () = Printf.printf "%d\\n" "x"').message)
      .toBe('This expression has type string but an expression was expected of type int');
    expect(typeError('let s = "%d" in Printf.printf s 1').message)
      .toBe("This expression has type string but an expression was expected of type ('a, out_channel, unit) format");
  });
});

describe('type errors', () => {
  it.each([
    ['let x = 1 + "a"', 1, 13, 'This expression has type string but an expression was expected of type int'],
    ['let x = 1.5 + 2', 1, 9, 'This expression has type float but an expression was expected of type int'],
    ['let x = if 1 then 2 else 3', 1, 12,
      'This expression has type int but an expression was expected of type bool because it is in the condition of an if-statement'],
    ['let x = if true then 1 else "a"', 1, 29, 'This expression has type string but an expression was expected of type int'],
    ['let f x = if x then 1', 1, 21,
      'This expression has type int but an expression was expected of type unit because it is in the result of a conditional with no else branch'],
    ['let x = [1; "a"]', 1, 13, 'This expression has type string but an expression was expected of type int'],
    ['let x = 1 :: ["a"]', 1, 14,
      'This expression has type string list but an expression was expected of type int list. Type string is not compatible with type int'],
    ['let x = 3 4', 1, 9, 'This expression has type int. This is not a function; it cannot be applied.'],
    ['let f x = x + 1\nlet y = f 1 2', 2, 13,
      "This function has type int -> int. It is applied to too many arguments; maybe you forgot a `;'."],
    ['let x = undefined', 1, 9, 'Unbound value undefined'],
    ['let x = 1 +! 2', 1, 9, 'Unbound value (+!)'],
    ['let x = Foo 1', 1, 9, 'Unbound constructor Foo'],
    ['let x = Some', 1, 9, 'The constructor Some expects 1 argument(s), but is applied here to 0 argument(s)'],
    ['let x = None 1', 1, 9, 'The constructor None expects 0 argument(s), but is applied here to 1 argument(s)'],
    ['let f = function 0 -> 1 | "a" -> 2', 1, 27,
      'This pattern matches values of type string but a pattern was expected which matches values of type int'],
    ['let f = function 0 -> 1 | _ -> "a"', 1, 32, 'This expression has type string but an expression was expected of type int'],
    ['let (a, b) = (1, 2, 3)', 1, 15, "This expression has type int * int * int but an expression was expected of type 'a * 'b"],
    ['let rec f x = f', 1, 15,
      "This expression has type 'a -> 'b but an expression was expected of type 'b. The type variable 'b occurs inside 'a -> 'b"],
    ['let rec f n = if n = 0 then 0 else f "n"', 1, 38, 'This expression has type string but an expression was expected of type int'],
    ['let f (x, x) = x', 1, 11, 'Variable x is bound several times in this matching'],
    ['let f = function (x, _) | (_, 0) -> x', 1, 18, 'Variable x must occur on both sides of this | pattern'],
    ['type p = { x : int; y : int }\nlet a = { x = 1 }', 2, 9, 'Some record fields are undefined: y'],
    ['type p = { x : int }\nlet a = { x = 1; z = 2 }', 2, 9, 'Unbound record field z'],
    ['type p = { x : int }\nlet f v = v.x <- 1', 2, 11, 'The record field x is not mutable'],
    ['let f v = v.nope', 1, 11, 'Unbound record field nope'],
    ['type t = A of nope', 1, 15, 'Unbound type constructor nope'],
    ['type t = A of int list list option list array int', 1, 15,
      'The type constructor int expects 0 argument(s), but is here applied to 1 argument(s)'],
    ["type t = A of 'a", 1, 15, "The type variable 'a is unbound in this type declaration"],
    ['type t = t', 1, 6, 'The type abbreviation t is cyclic'],
    ['let (x : string) = 3', 1, 20, 'This expression has type int but an expression was expected of type string'],
    ['let x = -. 1', 1, 12, 'This expression has type int but an expression was expected of type float'],
    ['let x = not 1', 1, 13, 'This expression has type int but an expression was expected of type bool'],
    ['let x = "abc".[true]', 1, 16, 'This expression has type bool but an expression was expected of type int'],
    ['exception E of int\nlet x = try 0 with E s -> String.length s', 2, 41,
      'This expression has type int but an expression was expected of type string'],
    ['let x = while 1 do () done', 1, 15,
      'This expression has type int but an expression was expected of type bool because it is in the condition of a while-loop'],
  ])('%s', (source, line, column, message) => {
    expect(typeError(source)).toEqual({ line, column, message });
  });

  it('gives the span of the faulty expression', () => {
    const [error] = analyze('let total =\n  1 + String.length\n    42').errors;
    expect(error).toMatchObject({ line: 3, column: 5, endLine: 3, endColumn: 7 });
  });
});

describe('running ill-typed programs', () => {
  it('runs the definitions before the first type error, like the toplevel', () => {
    const result = interpret('let () = print_string "before"\nlet x = 1 + "a"\nlet () = print_string "after"');
    expect(result.output).toBe('before');
    expect(result.errors).toEqual([{
      line: 2, column: 13, endLine: 2, endColumn: 16,
      message: 'Error: This expression has type string but an expression was expected of type int',
    }]);
  });

  it('never runs ill-typed code, even in a branch that would not be taken', () => {
    const result = interpret('let f x = if x then 1 else undefined_name\nlet () = print_int (f true)');
    expect(result.output).toBe('');
    expect(result.errors[0].message).toBe('Error: Unbound value undefined_name');
  });

  it('reports a runtime error that happens before the ill-typed definition', () => {
    const result = interpret('let x = List.hd []\nlet y = 1 + "a"');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toBe('Exception: Failure "hd"');
  });
});

describe('warnings', () => {
  it.each([
    ['let f = function Some x -> x', 'None'],
    ['let f = function [] -> 0 | [x] -> x', '_ :: _ :: _'],
    ['let f = function 0 -> "a" | 1 -> "b"', '2'],
    ['let f = function "a" -> 1', '""'],
    ['let f = function true -> 1', 'false'],
    ['let f a b = match a, b with true, _ -> 1 | _, false -> 2', '(false, true)'],
    ['type t = A | B of int | C\nlet f = function A -> 1 | B 0 -> 2', 'C'],
    ['type t = A | B of int\nlet f = function A -> 1 | B 0 -> 2', 'B 1'],
    ['let f = function Some (Some _) -> 1 | None -> 0', 'Some None'],
    ['let f = function (Some _, _) -> 1 | (None, []) -> 0', '(None, _ :: _)'],
    ['type r = { a : bool; b : int }\nlet f = function { a = true; _ } -> 1', '{a = false; b = _}'],
    ['let f = function x when x > 0 -> 1', '_'],
    ['let f = function [| a |] -> a', '_'],
  ])('reports the missing case of %s', (source, example) => {
    expect(warnings(source).map((w) => w.replace(/^.*not matched: /, ''))).toEqual([example]);
  });

  it.each([
    'let f = function Some x -> x | None -> 0',
    'let f = function [] -> 0 | _ :: t -> List.length t',
    'let f = function true -> 1 | false -> 0',
    'let f = function (a, b) -> a + b',
    'let f = function 0 -> 1 | n -> n',
    'let f a b = match a, b with [], _ -> 0 | _, [] -> 1 | _ :: _, _ :: _ -> 2',
    'type t = A | B of int\nlet f = function A -> 1 | B 0 -> 2 | B _ -> 3',
    'let f = function Some x when x > 0 -> x | Some _ | None -> 0',
    'let f () = try raise Exit with Exit -> 0',
    'let (a, b) = (1, 2)',
  ])('accepts the exhaustive %s', (source) => {
    expect(warnings(source)).toEqual([]);
  });

  it('reports unused cases', () => {
    expect(warnings('let f = function _ -> 1 | 0 -> 2'))
      .toEqual(['1:27 Warning 11 [redundant-case]: this match case is unused.']);
    expect(warnings('let f = function Some _ -> 1 | None -> 2 | Some 3 -> 4'))
      .toEqual(['1:44 Warning 11 [redundant-case]: this match case is unused.']);
    expect(warnings('let f = function (0 | 1) -> 1 | 1 -> 2 | _ -> 3'))
      .toEqual(['1:33 Warning 11 [redundant-case]: this match case is unused.']);
  });

  it('reports refutable patterns in let and fun', () => {
    expect(warnings('let Some x = Some 1')).toHaveLength(1);
    expect(warnings('let f [a; b] = a + b')).toHaveLength(1);
    expect(warnings('let f = fun (Some x) -> x')).toHaveLength(1);
  });

  it('reports statements whose value is dropped', () => {
    expect(warnings('let () = 1 + 1; ()'))
      .toEqual(['1:10 Warning 10 [non-unit-statement]: this expression should have type unit.']);
    expect(warnings('let f x y = x + y\nlet () = f 1; ()')).toEqual([
      '2:10 Warning 5 [ignored-partial-application]: this function application is partial, maybe some arguments are missing.',
    ]);
  });

  it('attaches the warnings to the execution result without stopping it', () => {
    const result = interpret('let f = function Some x -> x\nlet () = print_int (f (Some 3))');
    expect(result.output).toBe('3');
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });
});

describe('usefulness algorithm', () => {
  const bool: Family = { kind: 'finite', constructors: [{ name: 'true', arity: 0 }, { name: 'false', arity: 0 }] };
  const T: Pat = { kind: 'con', name: 'true', args: [], family: bool };
  const F: Pat = { kind: 'con', name: 'false', args: [], family: bool };
  const pair = (a: Pat, b: Pat): Pat => ({
    kind: 'con', name: 'pair', args: [a, b],
    family: { kind: 'finite', constructors: [{ name: 'pair', arity: 2 }] },
    show: (args) => `(${args.join(', ')})`,
  });
  const check = (...patterns: Pat[]) => checkMatch(patterns.map((pattern) => ({ pattern, guarded: false })));

  it('finds the missing combination in a matrix', () => {
    expect(check(pair(T, T), pair(F, F), pair(T, F))).toEqual({ unmatched: '(false, true)', redundant: [] });
    expect(check(pair(T, WILD), pair(WILD, T))).toEqual({ unmatched: '(false, false)', redundant: [] });
  });

  it('recognizes complete matrices and redundant rows', () => {
    expect(check(pair(T, WILD), pair(F, WILD))).toEqual({ unmatched: null, redundant: [] });
    expect(check(pair(T, WILD), pair(WILD, T), pair(WILD, WILD), pair(F, F)))
      .toEqual({ unmatched: null, redundant: [3] });
    expect(check({ kind: 'or', left: T, right: F }, T)).toEqual({ unmatched: null, redundant: [1] });
  });
});

describe('editor support', () => {
  it('gives the type of the innermost expression at a position', () => {
    const analysis = analyze('let add x y = x + y\nlet r = List.map (add 1) [1; 2]');
    expect(analysis.typeAt(1, 5)?.type).toBe('int -> int -> int');
    expect(analysis.typeAt(1, 9)?.type).toBe('int');
    expect(analysis.typeAt(2, 5)?.type).toBe('int list');
    expect(analysis.typeAt(2, 12)?.type).toBe('(int -> int) -> int list -> int list');
    expect(analysis.typeAt(2, 20)?.type).toBe('int -> int -> int');
    expect(analysis.typeAt(2, 22)?.type).toBe('int -> int');
    expect(analysis.typeAt(2, 18)?.type).toBe('int list');
  });

  it('still answers for the code before an error', () => {
    const analysis = analyze('let id x = x\nlet bad = 1 + "a"');
    expect(analysis.errors).toHaveLength(1);
    expect(analysis.typeAt(1, 5)?.type).toBe("'a -> 'a");
  });

  it('reports syntax errors as diagnostics', () => {
    expect(analyze('let x = (1').errors[0].message).toBe("Syntax error: Expected ')' but found the end of the file");
  });
});
