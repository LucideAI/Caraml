import { describe, expect, it } from 'vitest';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { typeDefToString } from './format';
import { ParseError } from './types';
import type { Expr, Pattern, TopLevel } from './types';

function parse(source: string): TopLevel[] {
  return new Parser(new Lexer(source).tokenize()).parse();
}

/** Renders a pattern as a compact S-expression. */
function showPattern(p: Pattern): string {
  switch (p.kind) {
    case 'pwild': return '_';
    case 'pvar': return p.name;
    case 'punit': return '()';
    case 'pliteral': return JSON.stringify(p.value);
    case 'prange': return `(range ${p.low} ${p.high})`;
    case 'ptuple': return `(tuple ${p.elements.map(showPattern).join(' ')})`;
    case 'plist': return `(list ${p.elements.map(showPattern).join(' ')})`.replace(' )', ')');
    case 'parray': return `(array ${p.elements.map(showPattern).join(' ')})`;
    case 'pcons': return `(:: ${showPattern(p.head)} ${showPattern(p.tail)})`;
    case 'pconstructor': return p.arg ? `(${p.name} ${showPattern(p.arg)})` : p.name;
    case 'precord': return `{${p.fields.map((f) => `${f.name}=${showPattern(f.pattern)}`).join(' ')}}`;
    case 'por': return `(| ${showPattern(p.left)} ${showPattern(p.right)})`;
    case 'palias': return `(as ${showPattern(p.pattern)} ${p.name})`;
    case 'pannot': return `(: ${showPattern(p.pattern)})`;
  }
}

/** Renders an expression as a compact S-expression, to check how it was grouped. */
function show(e: Expr): string {
  const all = (items: Expr[]) => items.map(show).join(' ');
  const cases = (items: { pattern: Pattern; guard?: Expr; body: Expr }[]) =>
    items.map((c) => `[${showPattern(c.pattern)}${c.guard ? ` when ${show(c.guard)}` : ''} -> ${show(c.body)}]`).join(' ');
  switch (e.kind) {
    case 'literal': return JSON.stringify(e.value);
    case 'unit': return '()';
    case 'var': return e.name;
    case 'constructor': return e.arg ? `(${e.name} ${show(e.arg)})` : e.name;
    case 'fun': return `(fun ${e.params.map(showPattern).join(' ')} -> ${show(e.body)})`;
    case 'app': return `(${show(e.func)} ${all(e.args)})`;
    case 'binop': return `(${e.op} ${show(e.left)} ${show(e.right)})`;
    case 'unary': return `(neg ${show(e.expr)})`;
    case 'if': return `(if ${show(e.cond)} ${show(e.then)}${e.else ? ' ' + show(e.else) : ''})`;
    case 'match': return `(match ${show(e.expr)} ${cases(e.cases)})`;
    case 'try': return `(try ${show(e.expr)} ${cases(e.cases)})`;
    case 'tuple': return `(tuple ${all(e.elements)})`;
    case 'list': return `(list ${all(e.elements)})`.replace(' )', ')');
    case 'array': return `(array ${all(e.elements)})`;
    case 'cons': return `(:: ${show(e.head)} ${show(e.tail)})`;
    case 'sequence': return `(seq ${all(e.exprs)})`;
    case 'let':
      return `(let${e.rec ? 'rec' : ''} ${e.bindings.map((b) => `[${showPattern(b.pattern)} ${show(b.expr)}]`).join(' ')} ${show(e.body)})`;
    case 'record':
      return `{${e.base ? show(e.base) + ' with ' : ''}${e.fields.map((f) => `${f.name}=${show(f.value)}`).join(' ')}}`;
    case 'field': return `(. ${show(e.expr)} ${e.field})`;
    case 'setfield': return `(<- (. ${show(e.expr)} ${e.field}) ${show(e.value)})`;
    case 'index': return `(${e.target === 'array' ? '.()' : '.[]'} ${show(e.expr)} ${show(e.index)})`;
    case 'setindex': return `(<- (.() ${show(e.expr)} ${show(e.index)}) ${show(e.value)})`;
    case 'for': return `(for ${e.var} ${show(e.start)} ${e.up ? 'to' : 'downto'} ${show(e.end)} ${show(e.body)})`;
    case 'while': return `(while ${show(e.cond)} ${show(e.body)})`;
    case 'assert': return `(assert ${show(e.expr)})`;
    case 'localopen': return `(open ${e.module} ${show(e.body)})`;
    case 'annot': return `(: ${show(e.expr)})`;
  }
}

/** Parses a single expression. */
function expr(source: string): string {
  const [item, ...rest] = parse(source);
  expect(rest).toEqual([]);
  return show(item as Expr);
}

function syntaxError(source: string): ParseError {
  try {
    parse(source);
  } catch (e) {
    if (e instanceof ParseError) return e;
    throw e;
  }
  throw new Error(`expected a syntax error in: ${source}`);
}

describe('operator precedence and associativity', () => {
  it.each([
    ['1 + 2 * 3', '(+ 1 (* 2 3))'],
    ['1 * 2 + 3', '(+ (* 1 2) 3)'],
    ['a - b - c', '(- (- a b) c)'],
    ['a / b * c mod d', '(mod (* (/ a b) c) d)'],
    ['2. ** 3. ** 2.', '(** 2 (** 3 2))'],
    ['a ^ b ^ c', '(^ a (^ b c))'],
    ['a @ b @ c', '(@ a (@ b c))'],
    ['a :: b :: c', '(:: a (:: b c))'],
    ['1 :: [] @ l', '(@ (:: 1 (list)) l)'],
    ['a + b :: c', '(:: (+ a b) c)'],
    ['a = b && c <> d || e', '(|| (&& (= a b) (<> c d)) e)'],
    ['a || b || c', '(|| a (|| b c))'],
    ['a < b = c', '(= (< a b) c)'],
    ['a +. b *. c', '(+. a (*. b c))'],
    ['x land 3 lsl 2', '(land x (lsl 3 2))'],
    ['a or b & c', '(|| a (&& b c))'],
  ])('%s', (source, expected) => {
    expect(expr(source)).toBe(expected);
  });

  it('gives user-defined operators the precedence of their first character', () => {
    expect(expr('a +! b * c')).toBe('(+! a (* b c))');
    expect(expr('a *! b + c')).toBe('(+ (*! a b) c)');
    expect(expr('a >>= f >>= g')).toBe('(>>= (>>= a f) g)');
    expect(expr('a ^^ b ^^ c')).toBe('(^^ a (^^ b c))');
    expect(expr('a <+> b + c')).toBe('(<+> a (+ b c))');
  });

  it('desugars the application operators', () => {
    expect(expr('x |> f |> g')).toBe('(g (f x))');
    expect(expr('f @@ g @@ x')).toBe('(f (g x))');
    expect(expr('print_int @@ 1 + 2')).toBe('(print_int (+ 1 2))');
  });
});

describe('application and unary operators', () => {
  it.each([
    ['f x y', '(f x y)'],
    ['f x + g y', '(+ (f x) (g y))'],
    ['f (g x) y', '(f (g x) y)'],
    ['f -1', '(- f 1)'],
    ['f (-1)', '(f -1)'],
    ['-x + y', '(+ (neg x) y)'],
    ['- f x', '(neg (f x))'],
    ['2 * -3', '(* 2 -3)'],
    ['3 - -2', '(- 3 -2)'],
    ['-. x *. y', '(*. (neg x) y)'],
    ['not a || b', '(|| (not a) b)'],
    ['f !r', '(f (! r))'],
    ['!r + 1', '(+ (! r) 1)'],
    ['!r.contents', '(. (! r) contents)'],
    ['Some x :: l', '(:: (Some x) l)'],
    ['f None x', '(f None x)'],
    ['Node (l, v, r)', '(Node (tuple l v r))'],
    ['f a.(0) b.x s.[1]', '(f (.() a 0) (. b x) (.[] s 1))'],
    ['m.(i).(j)', '(.() (.() m i) j)'],
    ['assert (x > 0)', '(assert (> x 0))'],
    ['List.map succ l', '(List.map succ l)'],
    ['A.B.c', 'A.B.c'],
    ['M.Leaf', 'Leaf'],
    ['List.(length l + 1)', '(open List (+ (length l) 1))'],
    ['(+) 1 2', '(+ 1 2)'],
    ['List.fold_left ( * ) 1 l', '(List.fold_left * 1 l)'],
    ['(f x : int)', '(: (f x))'],
  ])('%s', (source, expected) => {
    expect(expr(source)).toBe(expected);
  });
});

describe('control flow, sequences and assignment', () => {
  it.each([
    ['a; b; c', '(seq a b c)'],
    ['if a then b; c', '(seq (if a b) c)'],
    ['if a then b else c; d', '(seq (if a b c) d)'],
    ['if a then if b then c else d', '(if a (if b c d))'],
    ['if a then x := 1 else y := 2', '(if a (:= x 1) (:= y 2))'],
    ['1 + if a then 2 else 3', '(+ 1 (if a 2 3))'],
    ['x := !x + 1; y', '(seq (:= x (+ (! x) 1)) y)'],
    ['a.(i) <- v + 1', '(<- (.() a i) (+ v 1))'],
    ['r.f <- g x; r', '(seq (<- (. r f) (g x)) r)'],
    ['r := 1, 2', '(:= r (tuple 1 2))'],
    ['fun x -> x; y', '(fun x -> (seq x y))'],
    ['fun x y -> x + y', '(fun x y -> (+ x y))'],
    ['let x = 1 in x; y', '(let [x 1] (seq x y))'],
    ['let x = 1 and y = 2 in x', '(let [x 1] [y 2] x)'],
    ['let rec f x = g x and g x = f x in f', '(letrec [f (fun x -> (g x))] [g (fun x -> (f x))] f)'],
    ['let f x : int = x in f', '(let [f (fun x -> (: x))] f)'],
    ['let (a, b) = p in a', '(let [(tuple a b) p] a)'],
    ['let a, b = 1, 2 in a', '(let [(tuple a b) (tuple 1 2)] a)'],
    ['let open M in f x', '(open M (f x))'],
    ['1, 2, 3', '(tuple 1 2 3)'],
    ['(1, 2), 3', '(tuple (tuple 1 2) 3)'],
    ['[1; 2; 3]', '(list 1 2 3)'],
    ['[1, 2; 3, 4]', '(list (tuple 1 2) (tuple 3 4))'],
    ['[| a; b |]', '(array a b)'],
    ['[f x; g y;]', '(list (f x) (g y))'],
    ['begin a; b end', '(seq a b)'],
    ['for i = 1 to n do f i done', '(for i 1 to n (f i))'],
    ['while !r > 0 do decr r done; !r', '(seq (while (> (! r) 0) (decr r)) (! r))'],
    ['{ x = 1; y = f 2 }', '{x=1 y=(f 2)}'],
    ['{ p with x = 1 }', '{p with x=1}'],
    ['{ x; y }', '{x=x y=y}'],
    ['{ M.x = 1; y = 2 }', '{x=1 y=2}'],
    ['try f x with Not_found -> 0 | Failure _ -> 1', '(try (f x) [Not_found -> 0] [(Failure _) -> 1])'],
  ])('%s', (source, expected) => {
    expect(expr(source)).toBe(expected);
  });
});

describe('patterns', () => {
  const firstCase = (source: string) => expr(`match v with ${source} -> 0`).replace(/^\(match v \[(.*) -> 0\]\)$/, '$1');

  it.each([
    ['x :: y :: rest', '(:: x (:: y rest))'],
    ['a, b :: c', '(tuple a (:: b c))'],
    ['0, _ | _, []', '(| (tuple 0 _) (tuple _ (list)))'],
    ['y :: t as l', '(as (:: y t) l)'],
    ['a :: (b :: _ as rest)', '(:: a (as (:: b _) rest))'],
    ['Some (Some x)', '(Some (Some x))'],
    ['Node (l, _, r)', '(Node (tuple l _ r))'],
    ['Stack.Empty', 'Empty'],
    ['1 | 2 | 3', '(| (| 1 2) 3)'],
    ['-3', '-3'],
    ["'a' .. 'z'", '(range a z)'],
    ['{ x; y = 0; _ }', '{x=x y=0}'],
    ['[a; b]', '(list a b)'],
    ['(x : int)', '(: x)'],
    ['[| a; _ |]', '(array a _)'],
  ])('%s', (source, expected) => {
    expect(firstCase(source)).toBe(expected);
  });

  it('parses guards and several cases', () => {
    expect(expr('function x when x > 0 -> 1 | _ -> 0'))
      .toBe('(fun function -> (match function [x when (> x 0) -> 1] [_ -> 0]))');
  });

  it('lets an inner match take all the following cases', () => {
    expect(expr('match a with 0 -> match b with 1 -> x | 2 -> y'))
      .toBe('(match a [0 -> (match b [1 -> x] [2 -> y])])');
  });
});

describe('declarations', () => {
  const typeDecl = (source: string) => {
    const [item] = parse(source);
    if (item.kind !== 'typedecl') throw new Error('not a type declaration');
    return item.decls.map(typeDefToString).join(' and ');
  };

  it.each([
    'type color = Red | Green | Blue',
    "type 'a tree = Leaf | Node of 'a tree * 'a * 'a tree",
    "type ('a, 'b) either = Left of 'a | Right of 'b",
    'type point = { x : float; mutable y : float }',
    'type f = int -> (int -> int) -> int list option',
    "type t = (int * string) list * ('a, bool) Hashtbl.t",
    'type handle',
  ])('round-trips %s', (source) => {
    expect(typeDecl(source)).toBe(source);
  });

  it('accepts a leading bar and mutually recursive types', () => {
    expect(typeDecl('type t =\n  | A\n  | B of u\nand u = t list')).toBe('type t = A | B of u and type u = t list');
  });

  it('splits structure items without `;;`', () => {
    const kinds = parse(`
      open List
      type t = A
      exception E of int
      let x = 1
      let f y = x + y
      module M = struct let z = 2 end
      module type S = sig val z : int end
      module N = M
      let () = print_int (f M.z)
    `).map((item) => item.kind);
    expect(kinds).toEqual(['open', 'typedecl', 'exceptiondecl', 'def', 'def', 'module', 'moduletype', 'modulealias', 'def']);
  });

  it('distinguishes definitions from top-level expressions', () => {
    expect(parse('let x = 1 in x + 1;; let y = 2;; y').map((item) => item.kind)).toEqual(['let', 'def', 'var']);
  });

  it('names operators defined between parentheses', () => {
    const [item] = parse('let ( +! ) a b = a + b');
    expect(item.kind === 'def' && showPattern(item.bindings[0].pattern)).toBe('+!');
  });
});

describe('lexer', () => {
  const tokens = (source: string) => new Lexer(source).tokenize().slice(0, -1).map((t) => `${t.type}:${t.value}`);

  it('separates characters from type variables', () => {
    expect(tokens("'a' 'a '\\n' x'")).toEqual(['CHAR:a', "TYPEVAR:'a", 'CHAR:\n', "IDENT:x'"]);
  });

  it('reads numbers in every notation', () => {
    expect(tokens('42 1_000 0xFF 0b101 0o17 3.14 2. 1e3 1.5e-2')).toEqual([
      'INT:42', 'INT:1000', 'INT:255', 'INT:5', 'INT:15', 'FLOAT:3.14', 'FLOAT:2.', 'FLOAT:1e3', 'FLOAT:1.5e-2',
    ]);
  });

  it('applies the longest-match rule to operators', () => {
    expect(tokens('a<-b x|>f [|1|] a.(i)<-1 !r <> ->').filter((t) => t.startsWith('SYM')).map((t) => t.slice(4)))
      .toEqual(['<-', '|>', '[|', '|]', '.', '(', ')', '<-', '!', '<>', '->']);
  });

  it('decodes escapes in strings', () => {
    expect(tokens('"a\\tb\\n\\"q\\" \\\\ \\065\\x42"')).toEqual(['STRING:a\tb\n"q" \\ AB']);
  });

  it('skips nested comments and strings inside comments', () => {
    expect(tokens('1 (* a (* b *) "*)" c *) 2')).toEqual(['INT:1', 'INT:2']);
  });
});

describe('source locations', () => {
  it('records the span of every node', () => {
    const [item] = parse('let total =\n  add 1\n      (2 * 3)');
    if (item.kind !== 'def') throw new Error('not a definition');
    const call = item.bindings[0].expr;
    expect(call.loc).toEqual({ line: 2, column: 3, endLine: 3, endColumn: 14 });
    expect(call.kind === 'app' && call.args[1].loc).toEqual({ line: 3, column: 8, endLine: 3, endColumn: 13 });
  });
});

describe('syntax errors', () => {
  it.each([
    ['let x = (1 + 2', 1, 15, "Expected ')' but found the end of the file"],
    ['let x = [1; 2\nlet y = 3', 2, 1, "Expected ']' but found 'let'"],
    ['let = 3', 1, 5, "Expected a pattern but found '='"],
    ['if x then', 1, 10, 'Expected an expression but found the end of the file'],
    ['match x with', 1, 13, 'Expected a pattern but found the end of the file'],
    ['let f x = x +', 1, 14, 'Expected an expression but found the end of the file'],
    ['let s = "abc', 1, 9, 'String literal not terminated'],
    ['(* never closed', 1, 1, 'Comment not terminated'],
    ['let x = 1 ? 2', 1, 11, "Expected an expression but found '?'"],
    ['let f ~x = x', 1, 7, 'Labelled and optional arguments are not supported yet'],
    ['let x = lazy 1', 1, 9, 'Lazy values are not supported yet'],
    ['module F (X : S) = struct end', 1, 10, 'Functors are not supported yet'],
    ['let x = `A', 1, 9, 'Polymorphic variants are not supported yet'],
    ['"a".[0] <- \'b\'', 1, 9, 'Strings are immutable: use Bytes to modify characters'],
  ])('%s', (source, line, column, message) => {
    const error = syntaxError(source);
    expect({ line: error.line, column: error.column, message: error.message }).toEqual({ line, column, message });
  });
});
