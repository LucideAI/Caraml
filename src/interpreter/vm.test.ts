import { describe, expect, it, vi } from 'vitest';
import { interpret } from './index';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { Machine } from './vm';

// Some programs are long to run on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

const run = (source: string, options?: Parameters<typeof interpret>[1]) => {
  const result = interpret(source, options);
  expect(result.errors).toEqual([]);
  return result;
};
const valueOf = (source: string, name = 'r') => run(source).values.find((v) => v.name === name)?.value;

describe('virtual machine', () => {
  it('recurses far deeper than the JavaScript stack', () => {
    expect(valueOf('let rec build n = if n = 0 then [] else n :: build (n - 1)\nlet r = List.length (build 500000)')).toBe('500000');
  });

  it('compares deep structures without overflowing', () => {
    expect(valueOf(`
      type t = E | N of t
      let rec build n t = if n = 0 then t else build (n - 1) (N t)
      let r = build 300000 E = build 300000 E`)).toBe('true');
  });

  it('runs calls in tail position in constant space, through |> and @@ too', () => {
    const source = `
      let rec a n = if n = 0 then 0 else n - 1 |> b
      and b n = if n = 0 then 0 else a @@ (n - 1)
      let rec c n = match n with 0 -> 0 | n -> try c_body n with Not_found -> 1
      and c_body n = n
      let r = a 100001`;
    expect(run(source, { maxRecursionDepth: 20 }).values.find((v) => v.name === 'r')?.value).toBe('0');
  });

  it('keeps callbacks of the standard library off the JavaScript stack', () => {
    // Each level goes through List.fold_left.
    expect(valueOf(`
      let rec nest n = if n = 0 then 0 else List.fold_left (fun acc x -> acc + nest x) 1 [n - 1]
      let r = nest 50000`)).toBe('50000');
    expect(valueOf('let r = List.length (List.map string_of_int (List.init 200000 Fun.id))')).toBe('200000');
  });

  it('applies functions to too few and too many arguments', () => {
    expect(valueOf(`
      let add3 a b c = 100 * a + 10 * b + c
      let f = add3 1
      let g = f 2
      let pick b = if b then fst else snd
      let r = (g 3, f 4 5, pick true (6, 7), List.map (add3 0 1) [1; 2])`)).toBe('(123, 145, 6, [11; 12])');
    expect(valueOf('let compose f g x = f (g x)\nlet r = compose (fun x y -> x - y) succ 1 10')).toBe('-8');
  });

  it('evaluates arguments right to left', () => {
    const { output } = run('let p n = print_int n; n\nlet r = (p 1, p 2)\nlet f a b = a + b\nlet s = f (p 3) (p 4) + p 5');
    expect(output).toBe('21543');
  });

  it('captures variables at every depth, including recursive local functions', () => {
    expect(valueOf(`
      let make n =
        let rec even i = i = 0 || odd (i - 1) and odd i = i <> 0 && even (i - 1) in
        fun k -> let m = n + k in fun () -> (even m, odd m, n, k)
      let r = make 3 4 ()`)).toBe('(false, true, 3, 4)');
    expect(valueOf(`
      let fs = ref []
      let () = for i = 1 to 3 do fs := (fun () -> i) :: !fs done
      let r = List.map (fun f -> f ()) !fs`)).toBe('[3; 2; 1]');
  });

  it('restores the stack when an exception crosses calls and callbacks', () => {
    expect(valueOf(`
      exception Found of int
      let find p l = try List.iter (fun x -> if p x then raise (Found x)) l; -1 with Found x -> x
      let safe f = try f () with Division_by_zero -> 0 | Failure m when m = "no" -> 1
      let r = (let a = 10 in a + find (fun x -> x > 2) [1; 2; 3; 4]),
              safe (fun () -> 1 / 0),
              safe (fun () -> failwith "no"),
              (try safe (fun () -> failwith "other") with Failure m -> String.length m)`)).toBe('(13, 0, 1, 5)');
  });

  it('reports an uncaught exception where it was raised, even after a handler ignored it', () => {
    const result = interpret('let f () =\n  failwith "x"\nlet r =\n  try f () with Not_found -> ()');
    expect(result.errors).toMatchObject([{ line: 2, column: 3 }]);
  });

  it('matches cases in order, with guards and or-patterns', () => {
    expect(valueOf(`
      let f = function
        | (0, x) | (x, 0) when x > 5 -> x
        | (a, _) when a < 0 -> let b = a * 2 in b
        | (_, y) as p -> fst p + y
      let r = List.map f [(0, 9); (7, 0); (0, 1); (-3, 1); (1, 2)]`)).toBe('[9; 7; 1; -6; 3]');
  });

  it('shows the active calls after an error', () => {
    const result = interpret('let rec down n = if n = 0 then failwith "end" else 1 + down (n - 1)\nlet r = down 2');
    const frames = result.memoryState.frames.map((f) => [f.name, ...f.variables.map((v) => `${v.name}=${v.slot.text}`)]);
    expect(frames).toEqual([['Global'], ['down', 'n=2'], ['down', 'n=1'], ['down', 'n=0']]);
  });

  it('can be paused, resumed and stopped between two instructions', () => {
    const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
    const counter = new Machine(parse('let c = ref 0\nlet () = while !c < 300000 do incr c done'), undefined);
    let slices = 0;
    while (!counter.run(1)) slices++;
    expect(slices).toBeGreaterThan(2);
    expect(counter.error).toBeNull();
    expect(counter.summary()).toEqual([{ name: 'c', type: 'int ref', value: '{contents = 300000}' }]);

    const endless = new Machine(parse('let () = print_string "hi"; while true do () done'), undefined);
    expect(endless.run(5)).toBe(false);
    endless.stop('Interrupted');
    expect(endless.run()).toBe(true);
    expect(endless.outputText).toBe('hi');
    expect(endless.error?.message).toBe('Interrupted');
  });

  it('stops a program that prints without end', () => {
    expect(interpret('let () = while true do print_string "0123456789" done').errors[0].message).toMatch(/output limit/i);
  });
});
