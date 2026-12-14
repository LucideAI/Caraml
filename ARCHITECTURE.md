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
  Parser --> Evaluator[Evaluator and memory model]
  Runner --> API[Express API]
  API --> Tools[OCaml / Merlin / OCamlFormat]
  API --> DB[(SQLite)]
  API --> Learn[Learn OCaml instances]
```

## Browser interpreter

The interpreter under `src/interpreter/` is implemented specifically for Caraml:

1. `lexer.ts` converts OCaml source into tokens that carry their full source span. Operators follow OCaml's longest-match rule, so user-defined operators such as `>>=` lex as one token.
2. `parser.ts` is a recursive-descent parser. Infix operators are parsed by precedence climbing, with the precedence and associativity OCaml derives from an operator's first character. It produces a typed AST (`types.ts`) in which every node, pattern, and type expression records its location.
3. `evaluator.ts` evaluates the AST in lexical environments and maintains the call stack, heap, and type definitions shown in the memory view. Tail positions are evaluated in a loop rather than by recursion, so tail-recursive OCaml functions run in constant JavaScript stack.
4. `stdlib.ts` provides the supported part of the standard library (`List`, `Array`, `String`, `Char`, `Option`, `Hashtbl`, `Printf`, `Buffer`, `Queue`, `Stack`, and the core `Stdlib` functions).
5. `format.ts` and `display.ts` reproduce OCaml's text output: float printing, `Printf` conversions, and the toplevel's notation for values and types.

Supported language: `let` and `let rec ... and`, pattern matching (or-patterns, `as`, guards, records, ranges), algebraic data types and records with mutable fields, references, arrays, loops, exceptions, user-defined operators, and modules (`struct`, `open`, local opens). Functors, labelled arguments, polymorphic variants, lazy values, objects, and static type checking are not implemented; integers are IEEE doubles rather than 63-bit integers.

Execution is bounded by a step limit, a wall-clock limit, and a configurable recursion depth. Non-tail recursion is also bounded by the JavaScript stack. Errors are returned as structured editor diagnostics with a line and column rather than thrown through the React tree.

### Conformance corpus

`tests/conformance` holds OCaml programs with the output expected from the reference implementation (`accept/`) and ill-typed programs that must be refused (`reject/`). `src/interpreter/conformance.test.ts` runs every case; `known-failures.txt` lists the cases that do not pass yet and acts as a ratchet. `scripts/conformance-oracle.mjs` replays the corpus through a real `ocaml` in CI, so the expected outputs describe OCaml rather than this interpreter.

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
