# How Caraml checks, runs, and rewinds OCaml

Caraml runs OCaml in the browser without the OCaml compiler. A program goes through a parser, a static type checker, and a compiler to bytecode, then runs on a virtual machine inside a Web Worker. This note explains the three parts that took the most thought. Everything lives in [`src/interpreter`](../src/interpreter).

## Inferring types

Type inference answers two questions: which type does this expression have, and how general may it be?

The first is unification. Every unknown type is a variable; when the program applies `f` to `x`, the type of `f` must equal `type of x -> fresh variable`. Making two types equal fills in the variables. Caraml fills them in place, and records each change so that a failed attempt can be undone before the error message is written. Otherwise the message would show types already altered by the failure.

The second is generalization. In

```ocaml
let pair x = (x, x)
let a = pair 1
let b = pair "one"
```

`pair` must be usable at two types, so its variable has to become "for all `'a`". But a variable that also appears in the surrounding code must not. The textbook rule searches the whole environment to tell them apart. Caraml uses levels, as OCaml does: each variable remembers the nesting depth of the `let` that created it, and unifying two variables keeps the smaller depth. On leaving a `let`, the variables deeper than the current level are exactly those that can be generalized.

Mutation complicates this. If `ref []` had type `'a list ref` for all `'a`, one could store an integer and read a string. So only expressions that cannot allocate are generalized freely. OCaml relaxes the rule for variables that occur only in positions where a value is produced, never consumed, which is why `List.rev []` is still `'a list` while `ref []` is `'_weak1 list ref`. Caraml infers the variance of every declared type to apply the same rule.

Pattern matching is checked with Maranget's usefulness algorithm. It tells whether some value reaches a given row of a match. Asked about an extra wildcard row, it yields a value that no case handles, and that value becomes the example in the warning.

## Running on an explicit stack

The first evaluator walked the syntax tree recursively. It was short, but each OCaml call used several JavaScript calls, so programs failed at a few thousand nested calls, froze the page while they ran, and could not be interrupted.

Now a compiler turns the tree into instructions for a stack machine, a design close to OCaml's own bytecode. `fun x -> x + 1` becomes:

```text
Const 1        push the right operand
Local 0        push x
Binary +       replace both with their sum
Return
```

All the state of a program is in three arrays: values, call frames, and exception handlers. Several things follow:

- Recursion is bounded by a setting, one million calls, not by the browser.
- A call in tail position overwrites the current frame, so loops written as recursion take constant space.
- The machine can stop between two instructions and continue later. The worker runs it in slices of 30 ms and reads its messages in between, which is how the Stop button works.

Library functions such as `List.map` are written in TypeScript but call OCaml functions. If they did so directly, the recursion would be back in the JavaScript stack. They are generators instead: `List.map` *yields* the call it wants, the machine performs it on its own stack, and the generator resumes with the result.

The change also made programs faster, because names are resolved once by the compiler rather than looked up at each use:

| Program | Tree evaluator | Virtual machine |
| --- | --- | --- |
| `fib 30`, 1.3 million calls | 477 ms | 161 ms |
| Loop adding 5 million integers | 639 ms | 205 ms |
| Filter, map, and fold a list of 300,000 | 126 ms | 62 ms |
| Insert 100,000 values in a search tree | 1,008 ms | 383 ms |

Median of five runs in Node.js 26 on an Apple M5 Pro. These are times for this interpreter only; native OCaml is far faster.

## Going back in time

A debugger that steps backwards seems to need a record of every change. Caraml keeps none. To go back one step, it runs the program again from the start and stops one step earlier.

This is exact because a run depends only on the program, the seed of `Random`, and the readings of the clock, and the debugger replays both. It is fast enough because the number of steps is capped at 50,000, which replays in a fraction of a second.

At each stop, the debugger walks the memory from the variables in scope and collects the blocks they reach, following OCaml's representation: a list cell has two fields, `Node (l, v, r)` is one block of three, and `Empty` is not a block at all. Comparing two consecutive snapshots shows what the step created or modified, which the drawing highlights.

## Checking against OCaml

Tests written from memory tend to agree with the author, not with the language. The corpus in [`tests/conformance`](../tests/conformance) holds programs whose expected outputs and types describe the reference implementation, and a CI job replays it through a real `ocaml`. The cases Caraml does not handle are listed in a file that can only shrink: the test suite fails when a listed case starts to pass.
