// ══════════════════════════════════════════════════════════════════════════════
// OCaml Interpreter Type Definitions
// ══════════════════════════════════════════════════════════════════════════════

// ── Source locations ────────────────────────────────────────────────────────
/** A source span. Lines and columns are 1-based; the end position is exclusive. */
export interface Loc {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export const NO_LOC: Loc = { line: 0, column: 0, endLine: 0, endColumn: 0 };

export function spanLoc(start: Loc, end: Loc): Loc {
  return { line: start.line, column: start.column, endLine: end.endLine, endColumn: end.endColumn };
}

// ── Tokens ──────────────────────────────────────────────────────────────────
export type TokenType =
  | 'INT' | 'FLOAT' | 'STRING' | 'CHAR'
  | 'IDENT'      // lowercase identifier
  | 'UIDENT'     // capitalized identifier (constructor or module)
  | 'TYPEVAR'    // 'a
  | 'KW'         // reserved word; `value` is the word
  | 'SYM'        // punctuation or operator; `value` is the symbol
  | 'EOF';

export interface Token extends Loc {
  type: TokenType;
  value: string;
}

// ── Type expressions ────────────────────────────────────────────────────────
export type TypeExpr =
  | { kind: 'tvar'; name: string; loc: Loc }                       // 'a
  | { kind: 'tany'; loc: Loc }                                     // _
  | { kind: 'tcon'; name: string; args: TypeExpr[]; loc: Loc }     // int, 'a list, (int, string) Hashtbl.t
  | { kind: 'tarrow'; param: TypeExpr; result: TypeExpr; loc: Loc }
  | { kind: 'ttuple'; elements: TypeExpr[]; loc: Loc };

export interface ConstructorDecl { name: string; arg?: TypeExpr; loc: Loc }
export interface FieldDecl { name: string; mutable: boolean; type: TypeExpr; loc: Loc }

export type TypeDefBody =
  | { kind: 'variant'; constructors: ConstructorDecl[] }
  | { kind: 'record'; fields: FieldDecl[] }
  | { kind: 'alias'; type: TypeExpr }
  | { kind: 'abstract' };

export interface TypeDef { name: string; params: string[]; body: TypeDefBody; loc: Loc }

// ── Patterns ────────────────────────────────────────────────────────────────
export type LiteralType = 'int' | 'float' | 'string' | 'char' | 'bool';

export type Pattern =
  | { kind: 'pwild'; loc: Loc }
  | { kind: 'pvar'; name: string; loc: Loc }
  | { kind: 'punit'; loc: Loc }
  | { kind: 'pliteral'; type: LiteralType; value: number | string | boolean; loc: Loc }
  | { kind: 'prange'; low: string; high: string; loc: Loc }        // 'a' .. 'z'
  | { kind: 'ptuple'; elements: Pattern[]; loc: Loc }
  | { kind: 'plist'; elements: Pattern[]; loc: Loc }
  | { kind: 'parray'; elements: Pattern[]; loc: Loc }
  | { kind: 'pcons'; head: Pattern; tail: Pattern; loc: Loc }
  | { kind: 'pconstructor'; name: string; arg?: Pattern; loc: Loc }
  | { kind: 'precord'; fields: { name: string; pattern: Pattern }[]; loc: Loc }
  | { kind: 'por'; left: Pattern; right: Pattern; loc: Loc }
  | { kind: 'palias'; pattern: Pattern; name: string; loc: Loc }   // p as x
  | { kind: 'pannot'; pattern: Pattern; type: TypeExpr; loc: Loc }; // (p : t)

export interface MatchCase {
  pattern: Pattern;
  guard?: Expr;
  body: Expr;
}

// ── Expressions ─────────────────────────────────────────────────────────────
export interface LiteralNode { kind: 'literal'; type: LiteralType; value: number | string | boolean; loc: Loc }
export interface UnitNode { kind: 'unit'; loc: Loc }
/** A value name, possibly module-qualified (`List.map`) or an operator (`+`). */
export interface VarNode { kind: 'var'; name: string; loc: Loc }
export interface ConstructorNode { kind: 'constructor'; name: string; arg?: Expr; loc: Loc }
export interface FunNode { kind: 'fun'; params: Pattern[]; body: Expr; name?: string; loc: Loc }
export interface AppNode { kind: 'app'; func: Expr; args: Expr[]; loc: Loc }
/** Infix operator application; `op` is resolved like any other value name. */
export interface BinOpNode { kind: 'binop'; op: string; left: Expr; right: Expr; loc: Loc }
export interface UnaryNode { kind: 'unary'; op: '-' | '-.'; expr: Expr; loc: Loc }
export interface IfNode { kind: 'if'; cond: Expr; then: Expr; else?: Expr; loc: Loc }
export interface MatchNode { kind: 'match'; expr: Expr; cases: MatchCase[]; loc: Loc }
export interface TryNode { kind: 'try'; expr: Expr; cases: MatchCase[]; loc: Loc }
export interface TupleNode { kind: 'tuple'; elements: Expr[]; loc: Loc }
export interface ListNode { kind: 'list'; elements: Expr[]; loc: Loc }
export interface ArrayNode { kind: 'array'; elements: Expr[]; loc: Loc }
export interface ConsNode { kind: 'cons'; head: Expr; tail: Expr; loc: Loc }
export interface SequenceNode { kind: 'sequence'; exprs: Expr[]; loc: Loc }
export interface LetBinding { pattern: Pattern; expr: Expr; loc: Loc }
export interface LetNode { kind: 'let'; rec: boolean; bindings: LetBinding[]; body: Expr; loc: Loc }
export interface RecordNode { kind: 'record'; fields: { name: string; value: Expr }[]; base?: Expr; loc: Loc }
export interface FieldNode { kind: 'field'; expr: Expr; field: string; loc: Loc }
export interface SetFieldNode { kind: 'setfield'; expr: Expr; field: string; value: Expr; loc: Loc }
export interface IndexNode { kind: 'index'; target: 'array' | 'string'; expr: Expr; index: Expr; loc: Loc }
export interface SetIndexNode { kind: 'setindex'; expr: Expr; index: Expr; value: Expr; loc: Loc }
export interface ForNode { kind: 'for'; var: string; start: Expr; end: Expr; up: boolean; body: Expr; loc: Loc }
export interface WhileNode { kind: 'while'; cond: Expr; body: Expr; loc: Loc }
export interface AssertNode { kind: 'assert'; expr: Expr; loc: Loc }
export interface LocalOpenNode { kind: 'localopen'; module: string; body: Expr; loc: Loc }
export interface AnnotNode { kind: 'annot'; expr: Expr; type: TypeExpr; loc: Loc }

export type Expr =
  | LiteralNode | UnitNode | VarNode | ConstructorNode | FunNode | AppNode
  | BinOpNode | UnaryNode | IfNode | MatchNode | TryNode
  | TupleNode | ListNode | ArrayNode | ConsNode | SequenceNode | LetNode
  | RecordNode | FieldNode | SetFieldNode | IndexNode | SetIndexNode
  | ForNode | WhileNode | AssertNode | LocalOpenNode | AnnotNode;

// ── Structure items (top level and module bodies) ───────────────────────────
export interface DefNode { kind: 'def'; rec: boolean; bindings: LetBinding[]; loc: Loc }
export interface TypeDeclNode { kind: 'typedecl'; decls: TypeDef[]; loc: Loc }
export interface ExceptionDeclNode { kind: 'exceptiondecl'; name: string; arg?: TypeExpr; loc: Loc }
export interface OpenNode { kind: 'open'; module: string; loc: Loc }
export interface ModuleNode { kind: 'module'; name: string; items: TopLevel[]; loc: Loc }
export interface ModuleAliasNode { kind: 'modulealias'; name: string; target: string; loc: Loc }
/** `module type S = sig ... end`: parsed and skipped until signatures are checked. */
export interface ModuleTypeNode { kind: 'moduletype'; name: string; loc: Loc }

export type Decl =
  | DefNode | TypeDeclNode | ExceptionDeclNode | OpenNode
  | ModuleNode | ModuleAliasNode | ModuleTypeNode;

export type TopLevel = Decl | Expr;

/** @deprecated Use `Expr` or `TopLevel`. */
export type ASTNode = TopLevel;

// ── Runtime values ──────────────────────────────────────────────────────────
export type Value =
  | VInt | VFloat | VString | VChar | VBool | VUnit
  | VNil | VCons | VTuple | VFun | VRef | VConstructor
  | VBuiltin | VRecord | VArray | VHashtbl;

export interface VInt { tag: 'int'; value: number; }
export interface VFloat { tag: 'float'; value: number; }
export interface VString { tag: 'string'; value: string; }
export interface VChar { tag: 'char'; value: string; }
export interface VBool { tag: 'bool'; value: boolean; }
export interface VUnit { tag: 'unit'; }
/** Lists are immutable cons cells, as in OCaml: `x :: l` is O(1) and shares `l`. */
export interface VNil { tag: 'nil'; }
export interface VCons { tag: 'cons'; head: Value; tail: VList; }
export type VList = VNil | VCons;
export interface VTuple { tag: 'tuple'; elements: Value[]; }
export interface VFun { tag: 'fun'; params: Pattern[]; body: Expr; env: Environment; name?: string; }
export interface VRef { tag: 'ref'; value: Value; id: number; }
export interface VConstructor { tag: 'constructor'; name: string; value?: Value; }
export interface VBuiltin { tag: 'builtin'; name: string; fn: (args: Value[]) => Value; arity: number; applied: Value[]; }
export interface VRecord { tag: 'record'; fields: Map<string, Value>; }
export interface VArray { tag: 'array'; elements: Value[]; id: number; }
export interface VHashtbl { tag: 'hashtbl'; table: Map<string, { key: Value; values: Value[] }>; id: number; }

export const UNIT: VUnit = { tag: 'unit' };
export const NIL: VNil = { tag: 'nil' };
export const TRUE: VBool = { tag: 'bool', value: true };
export const FALSE: VBool = { tag: 'bool', value: false };

export function listFromArray(items: Value[], tail: VList = NIL): VList {
  let list = tail;
  for (let i = items.length - 1; i >= 0; i--) list = { tag: 'cons', head: items[i], tail: list };
  return list;
}

export function listToArray(list: VList): Value[] {
  const items: Value[] = [];
  for (let cell = list; cell.tag === 'cons'; cell = cell.tail) items.push(cell.head);
  return items;
}

// ── Environment ─────────────────────────────────────────────────────────────
export class Environment {
  bindings: Map<string, Value>;
  parent: Environment | null;
  name: string;

  constructor(parent: Environment | null = null, name: string = 'global') {
    this.bindings = new Map();
    this.parent = parent;
    this.name = name;
  }

  get(name: string): Value | undefined {
    for (let env: Environment | null = this; env; env = env.parent) {
      const val = env.bindings.get(name);
      if (val !== undefined) return val;
    }
    return undefined;
  }

  set(name: string, value: Value): void {
    this.bindings.set(name, value);
  }

  extend(name: string = 'local'): Environment {
    return new Environment(this, name);
  }

  /** Every visible binding, innermost scope winning. */
  allBindings(): Map<string, Value> {
    const chain: Environment[] = [];
    for (let env: Environment | null = this; env; env = env.parent) chain.push(env);
    const result = new Map<string, Value>();
    for (let i = chain.length - 1; i >= 0; i--) {
      for (const [k, v] of chain[i].bindings) result.set(k, v);
    }
    return result;
  }
}

// ── Error Types ─────────────────────────────────────────────────────────────
export class OCamlError extends Error {
  line: number;
  column: number;
  kind: string;

  constructor(message: string, line: number = 0, column: number = 0, kind: string = 'Error') {
    super(message);
    this.line = line;
    this.column = column;
    this.kind = kind;
  }
}

export class ParseError extends OCamlError {
  constructor(message: string, line: number = 0, column: number = 0) {
    super(message, line, column, 'Syntax error');
  }
}

export class RuntimeError extends OCamlError {
  constructor(message: string, loc: Loc = NO_LOC) {
    super(message, loc.line, loc.column, 'Runtime error');
  }
}
