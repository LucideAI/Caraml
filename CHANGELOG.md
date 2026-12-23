# Changelog

All notable changes to Caraml are documented here. The project follows semantic versioning.

## [Unreleased]

### Added

- Bytecode compiler and virtual machine replacing the recursive evaluator. Recursion is no longer limited by the JavaScript stack, and programs run two to three times faster.
- Step-by-step execution, forwards and backwards, with step over, step out, playback, and a slider over the whole run (`F10` and `Shift+F10`).
- Memory graph: variables, lists, trees, records, arrays, references, and closures drawn as boxes and arrows, with the changes of the last step highlighted.
- Programs run in a Web Worker: the page stays responsive, output appears while the program runs, and a Stop button interrupts it and keeps its partial results.
- Technical note on the type checker, the virtual machine, and the debugger (`docs/how-it-works.md`).
- Static type checker running in the browser: Hindley-Milner inference with let-polymorphism, the relaxed value restriction, variants, records, exceptions, modules, and typed `Printf` format strings. Ill-typed programs are refused with OCaml-style messages located on the faulty expression.
- Warnings for non-exhaustive pattern matching (with an example of an unmatched value), unused match cases, and statements whose value is dropped.
- Editor support without a backend: inferred types on hover and diagnostics while typing.
- Conformance corpus for inferred types (`tests/conformance/types`), checked against `ocamlc -i` in CI.
- Standard library: `Random`, `Sys.time`, `Printf.fprintf`, `stdout`/`flush`, and more `List` and `String` functions.
- Conformance corpus (`tests/conformance`) with a score reported by `npm run conformance` and in CI, and a CI job that checks the expected outputs against the reference `ocaml`.
- Parser support for `let rec ... and`, operator sections such as `( + )`, user-defined operators, `match a, b with`, pattern bindings (`let (a, b) = ...`), `as` and or-patterns, record patterns and `{ r with ... }`, mutable record fields, `s.[i]`, character ranges, type annotations, `assert`, and modules (`struct`, `open`, `M.(...)`).
- Standard library: `compare`, `incr`, `decr`, `Printf.sprintf` with widths and precisions, `Hashtbl`, `Option`, `Buffer`, `Queue`, `Stack`, and many more `List`, `Array`, and `String` functions.
- Source spans (line and column) on every AST node; editor diagnostics now point at the faulty expression.

### Changed

- The types shown in the console and the memory view are the statically inferred ones (`'a tree -> int`) instead of a guess from the runtime value.
- An error is no longer printed twice in the console.
- The interpreter's lexer, parser, and AST were rewritten; type expressions are parsed into an AST instead of being kept as strings.
- Lists are immutable cons cells, so `x :: l` is O(1).
- Calls in tail position no longer consume stack.
- The recursion limit is one million calls by default, instead of 5,000.
- Operator precedence, float printing, and `Printf` output now match OCaml.

### Fixed

- A closure now keeps the definition it captured when a top-level name is rebound.
- `a.field <- v` assigns the field instead of being read as a comparison.
- Built-in failures (`List.hd []`, division by zero, out-of-bounds access) raise OCaml exceptions that `try ... with` can catch.

### Security

- Updated DOMPurify, body-parser, proxy-addr, and React Router (now version 7) for published vulnerabilities.

## [1.0.0] - 2026-07-18

### Added

- Full Monaco-based multi-file OCaml IDE.
- Custom TypeScript lexer, parser, evaluator, and memory visualization.
- Native OCaml, Merlin, and OCamlFormat integration with browser fallback.
- Authentication, SQLite project persistence, public sharing, and forking.
- Learn OCaml exercise browsing, synchronization, and grading support.
- Account-free interactive guest playground with local browser persistence.
- Cross-platform automated tests and GitHub Actions CI.
- Reproducible non-root Docker deployment.

### Security

- Native execution is opt-in in production.
- User programs receive a minimal environment without application secrets.
- Anonymous execution is rate-limited and code payload size is bounded.
