# Caraml architecture

Caraml is a full-stack OCaml development environment with two complementary execution paths. The browser path keeps the application immediately usable; the native path adds the official OCaml toolchain in trusted or sandboxed environments.

```mermaid
flowchart LR
  UI[React application] --> Editor[Monaco editor]
  UI --> State[Zustand store]
  Editor --> Runner[Execution controller]
  Runner --> Browser[TypeScript OCaml interpreter]
  Browser --> Lexer[Lexer]
  Lexer --> Parser[Parser and AST]
  Parser --> Checker[Type checker]
  Checker --> VM[Bytecode compiler and virtual machine]
  VM --> Debugger[Debugger and memory graph]
  Runner --> API[Express API]
  API --> Tools[OCaml / Merlin / OCamlFormat]
  API --> DB[(SQLite)]
  API --> Learn[Learn OCaml instances]
```

## Browser interpreter

The interpreter under `src/interpreter/` is implemented specifically for Caraml:

1. `lexer.ts` converts OCaml source into tokens that carry their full source span. Operators follow OCaml's longest-match rule, so user-defined operators such as `>>=` lex as one token.
2. `parser.ts` is a recursive-descent parser. Infix operators are parsed by precedence climbing, with the precedence and associativity OCaml derives from an operator's first character. It produces a typed AST (`types.ts`) in which every node, pattern, and type expression records its location.
3. `typechecker.ts` infers the type of every expression before anything runs (see below).
4. `compiler.ts` turns the AST into the instructions of `opcodes.ts`, and `vm.ts` runs them (see below).
5. `stdlib.ts` provides the supported part of the standard library (`List`, `Array`, `String`, `Char`, `Option`, `Hashtbl`, `Printf`, `Buffer`, `Queue`, `Stack`, and the core `Stdlib` functions). Each built-in declares its OCaml type, which is the single source the type checker reads. Functions that call back into OCaml, such as `List.map`, are generators.
6. `format.ts` and `display.ts` reproduce OCaml's text output: float printing, `Printf` conversions, and the toplevel's notation for values and types.

Supported language: `let` and `let rec ... and`, pattern matching (or-patterns, `as`, guards, records, ranges), algebraic data types and records with mutable fields, references, arrays, loops, exceptions, user-defined operators, and modules (`struct`, `open`, local opens). Functors, labelled arguments, polymorphic variants, lazy values, and objects are not implemented; module signatures are parsed but not checked; integers are IEEE doubles rather than 63-bit integers.

### Compiler and virtual machine

The machine is a stack machine in the spirit of OCaml's own bytecode. The compiler resolves every name once, to a stack slot, a closure index, or the index of a top-level value, and knows the height of the stack at each instruction: a `let` leaves its value where it was computed.

- **Explicit state.** Values, call frames, and exception handlers live in arrays, never in the JavaScript call stack. Recursion depth is a setting (one million calls by default) and tail calls reuse their frame.
- **Callbacks without nesting.** A built-in that calls an OCaml function yields the call to the machine and is resumed with its result, so `List.fold_left` inside `List.fold_left` consumes no JavaScript stack.
- **Pausing.** Calls and loop iterations consume fuel. When it runs out the machine returns to its caller, which can check the clock, handle messages, and resume it.

`worker.ts` hosts the interpreter in a Web Worker. `session.ts` runs programs in slices of 30 ms, streams their output, and handles stop requests in between; `services/interpreter.ts` is the page's side. A program stopped by the user still reports what it printed and computed. Execution is also bounded by a wall-clock limit, the recursion depth, and the size of the output. Errors are returned as structured diagnostics with a line and column rather than thrown through the React tree.

### Debugger and memory graph

For step-by-step execution the program is compiled with `Step` instructions, which normal runs do not contain. `debugger.ts` goes forward by resuming the machine, and backward by running the program again from the start and stopping earlier. A run is deterministic because the seed of `Random` and the readings of the clock are replayed, so nothing has to be recorded while the program runs.

`snapshot.ts` describes the memory at a step: the variables of each frame and the blocks reachable from them, laid out as OCaml does (`Node (l, v, r)` is one block of three fields, constant constructors are immediate). Comparing two snapshots gives the changes to highlight. `utils/memoryLayout.ts` places the graph: lists run horizontally, trees grow downwards.

### Static type checker

`typechecker.ts` implements Hindley-Milner inference by destructive unification (`typeRepr.ts`):

- **Let-polymorphism with levels.** Each type variable records the depth of the `let` that created it; leaving a `let` generalizes the variables deeper than the current level, so the environment is never scanned.
- **Value restriction.** Only syntactic values are fully generalized. For other bindings the checker applies the relaxed restriction: a variable is still generalized when it occurs only in covariant positions, which requires inferring the variance of every declared type. `List.rev []` gets `'a list`, `ref []` gets `'_weak1 list ref`.
- **Declared types.** Variants, records (with mutable fields and type-directed field lookup), abbreviations, exceptions, and the types exported by modules. Redefining a type creates a distinct type.
- **Format strings.** A string literal used where a `format` is expected is typed from its conversions, so `Printf.printf "%d %s"` has type `int -> string -> unit`.
- **Pattern matching.** `exhaustiveness.ts` implements Maranget's usefulness algorithm to report non-exhaustive matches, with an example of an unmatched value, and unused cases.
- **Errors.** A failed unification is undone before the message is built, so the types are printed as they were, in the wording OCaml uses, at the span of the faulty expression.

Like the OCaml toplevel reading a file, the definitions before the first type error are executed and the error is reported afterwards. The same analysis backs the editor: types on hover and diagnostics while typing when no Merlin backend is available.

### Conformance corpus

`tests/conformance` holds OCaml programs with the output expected from the reference implementation (`accept/`), programs with the expected type of each top-level value (`types/`), and ill-typed programs that must be refused (`reject/`). `src/interpreter/conformance.test.ts` runs every case; `known-failures.txt` lists the cases that do not pass yet and acts as a ratchet. `scripts/conformance-oracle.mjs` replays the corpus through a real `ocaml` and `ocamlc -i` in CI, so the expected outputs describe OCaml rather than this interpreter.

## Native toolchain

The Express backend discovers a local or opam-managed OCaml toolchain and exposes bounded endpoints for evaluation, completion, type inspection, diagnostics, and formatting. Every request uses rate limits and timeouts.

Native execution is disabled by default in production. Operators must opt in with `CARAML_ENABLE_NATIVE_EXECUTION=1` and should only do so when the complete server runs inside a hardened sandbox with filesystem, network, CPU, and memory restrictions. User programs receive a minimal environment that excludes application secrets.

## Persistence and sharing

SQLite stores users and multi-file projects. JWT authentication protects private project routes. A project owner can create a public, unguessable share identifier; visitors may inspect a shared project and authenticated users may fork it.

The guest playground is entirely client-side. It persists only in local browser storage and never requires an account or backend write.

## Learn OCaml

Caraml can connect to an existing Learn OCaml server, list exercises, synchronize answers, and render grading reports. Where supported, grading runs in a sandboxed Web Worker in the browser; server routes provide compatibility fallbacks.

## Production boundaries

- The Docker image runs as a non-root user.
- `JWT_SECRET` is required for stable production sessions.
- SQLite storage is configured through `CARAML_DB_PATH`.
- Native OCaml execution is off by default in production.
- CORS is restricted to same-origin, local development, and explicit allow-listed origins.
- Code payloads, process duration, and anonymous request rates are bounded.
