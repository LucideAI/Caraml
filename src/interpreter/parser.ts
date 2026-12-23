import { ParseError, spanLoc } from './types';
import type {
  Token, Loc, Expr, TopLevel, Pattern, MatchCase, LetBinding,
  TypeExpr, TypeDef, TypeDefBody, ConstructorDecl, FieldDecl,
} from './types';

// ══════════════════════════════════════════════════════════════════════════════
// Recursive-descent parser for the OCaml subset supported by Caraml.
//
// Expression grammar, loosest to tightest (OCaml manual, section 11.7):
//
//   seq_expr   e1; e2
//   expr       let / if / fun / function / match / try        (extend to the right)
//              e1 := e2    e.f <- e2    e.(i) <- e2           (right)
//              e1, e2, ...
//              || or                                          (right)
//              && &                                           (right)
//              = < > | & $ ... and !=                         (left)
//              @ ^ ...                                        (right)
//              ::                                             (right)
//              + - ...                                        (left)
//              * / % ... mod land lor lxor                    (left)
//              ** ... lsl lsr asr                             (right)
//              - -.  (prefix)
//              f x y    Constr x    assert e
//              e.f   e.(i)   e.[i]
//              !e and other prefix operators
// ══════════════════════════════════════════════════════════════════════════════

interface InfixInfo { prec: number; right: boolean }

const KEYWORD_OPERATORS: Record<string, InfixInfo> = {
  or: { prec: 1, right: true },
  mod: { prec: 7, right: false }, land: { prec: 7, right: false },
  lor: { prec: 7, right: false }, lxor: { prec: 7, right: false },
  lsl: { prec: 8, right: true }, lsr: { prec: 8, right: true }, asr: { prec: 8, right: true },
};

/** Symbols that begin with an operator character but are punctuation. */
const NOT_INFIX = new Set(['|', '->', '<-', '|]', '=>']);

function infixInfo(tok: Token): InfixInfo | null {
  if (tok.type === 'KW') return KEYWORD_OPERATORS[tok.value] ?? null;
  if (tok.type !== 'SYM' || NOT_INFIX.has(tok.value)) return null;
  const v = tok.value;
  if (v === '||') return { prec: 1, right: true };
  if (v === '&&' || v === '&') return { prec: 2, right: true };
  if (v === '!=') return { prec: 3, right: false };
  if (v === '::') return { prec: 5, right: true };
  switch (v[0]) {
    case '=': case '<': case '>': case '|': case '&': case '$':
      return { prec: 3, right: false };
    case '@': case '^':
      return { prec: 4, right: true };
    case '+': case '-':
      return { prec: 6, right: false };
    case '*':
      return v.startsWith('**') ? { prec: 8, right: true } : { prec: 7, right: false };
    case '/': case '%':
      return { prec: 7, right: false };
    default:
      return null;
  }
}

function isPrefixOperator(tok: Token): boolean {
  if (tok.type !== 'SYM' || tok.value === '!=') return false;
  const v = tok.value;
  return v[0] === '!' || ((v[0] === '~' || v[0] === '?') && v.length > 1);
}

/** True when `tok` can appear between parentheses to name an operator: `( + )`. */
function isOperatorName(tok: Token): boolean {
  return infixInfo(tok) !== null || isPrefixOperator(tok) || (tok.type === 'SYM' && tok.value === ':=');
}

/** Expressions that extend as far to the right as possible. */
const EXPR_KEYWORDS = new Set(['let', 'if', 'fun', 'function', 'match', 'try']);

const UNSUPPORTED_KEYWORDS: Record<string, string> = {
  lazy: 'Lazy values',
  functor: 'Functors',
  include: '`include`',
  external: '`external` declarations',
  class: 'Classes',
  object: 'Objects',
  new: 'Objects',
  method: 'Objects',
};

export class Parser {
  private tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): TopLevel[] {
    return this.parseStructure(() => this.cur().type === 'EOF');
  }

  /** Parses a standalone type expression, such as a standard-library signature. */
  parseTypeExpr(): TypeExpr {
    const type = this.parseType();
    if (this.cur().type !== 'EOF') this.unexpected('the end of the type');
    return type;
  }

  // ── Token helpers ───────────────────────────────────────────────────────
  private cur(): Token { return this.tokens[this.pos]; }
  private peekTok(offset: number): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }
  private prev(): Token { return this.tokens[Math.max(this.pos - 1, 0)]; }

  private advance(): Token {
    const tok = this.cur();
    if (tok.type !== 'EOF') this.pos++;
    return tok;
  }

  private isSym(value: string, tok: Token = this.cur()): boolean {
    return tok.type === 'SYM' && tok.value === value;
  }

  private isKw(value: string, tok: Token = this.cur()): boolean {
    return tok.type === 'KW' && tok.value === value;
  }

  private eatSym(value: string): boolean {
    if (!this.isSym(value)) return false;
    this.pos++;
    return true;
  }

  private eatKw(value: string): boolean {
    if (!this.isKw(value)) return false;
    this.pos++;
    return true;
  }

  private describe(tok: Token): string {
    if (tok.type === 'EOF') return 'the end of the file';
    if (tok.type === 'STRING') return 'a string literal';
    return `'${tok.value}'`;
  }

  private error(message: string, tok: Token = this.cur()): never {
    throw new ParseError(message, tok.line, tok.column);
  }

  private unexpected(expected?: string): never {
    const tok = this.cur();
    if (tok.type === 'KW' && UNSUPPORTED_KEYWORDS[tok.value]) {
      this.error(`${UNSUPPORTED_KEYWORDS[tok.value]} are not supported yet`);
    }
    if ((this.isSym('~') || this.isSym('?')) && this.peekTok(1).type === 'IDENT') {
      this.error('Labelled and optional arguments are not supported yet');
    }
    this.error(expected
      ? `Expected ${expected} but found ${this.describe(tok)}`
      : `Unexpected ${this.describe(tok)}`);
  }

  private expectSym(value: string): Token {
    if (!this.isSym(value)) this.unexpected(`'${value}'`);
    return this.advance();
  }

  private expectKw(value: string): Token {
    if (!this.isKw(value)) this.unexpected(`'${value}'`);
    return this.advance();
  }

  private expectIdent(what = 'an identifier'): Token {
    if (this.cur().type !== 'IDENT') this.unexpected(what);
    return this.advance();
  }

  private expectUpper(what = 'a capitalized name'): Token {
    if (this.cur().type !== 'UIDENT') this.unexpected(what);
    return this.advance();
  }

  /** Span from `start` to the last consumed token. */
  private locFrom(start: Loc): Loc {
    return spanLoc(start, this.prev());
  }

  // ── Structure items ─────────────────────────────────────────────────────
  private parseStructure(atEnd: () => boolean): TopLevel[] {
    const items: TopLevel[] = [];
    for (;;) {
      while (this.eatSym(';;')) { /* separators */ }
      if (atEnd()) return items;
      if (this.cur().type === 'EOF') this.unexpected("'end'");
      items.push(this.parseStructureItem());
    }
  }

  private parseStructureItem(): TopLevel {
    const tok = this.cur();
    if (tok.type === 'KW') {
      switch (tok.value) {
        case 'let': {
          const next = this.peekTok(1);
          if (this.isKw('open', next) || this.isKw('module', next) || this.isKw('exception', next)) {
            return this.parseSeqExpr();
          }
          const { rec, bindings } = this.parseLetBindings();
          if (!this.isKw('in')) return { kind: 'def', rec, bindings, loc: this.locFrom(tok) };
          return this.finishLetExpr(tok, rec, bindings);
        }
        case 'type': return this.parseTypeDecl();
        case 'exception': return this.parseExceptionDecl();
        case 'open': return this.parseOpen();
        case 'module': return this.parseModule();
      }
    }
    return this.parseSeqExpr();
  }

  private parseOpen(): TopLevel {
    const tok = this.expectKw('open');
    this.eatSym('!');
    const module = this.parseModulePath();
    return { kind: 'open', module, loc: this.locFrom(tok) };
  }

  /** `A.B.C`, joined with dots. */
  private parseModulePath(): string {
    const parts = [this.expectUpper('a module name').value];
    while (this.isSym('.') && this.peekTok(1).type === 'UIDENT') {
      this.advance();
      parts.push(this.advance().value);
    }
    return parts.join('.');
  }

  private parseModule(): TopLevel {
    const tok = this.expectKw('module');
    if (this.eatKw('type')) {
      const name = this.advance().value;
      this.expectSym('=');
      this.skipModuleType();
      return { kind: 'moduletype', name, loc: this.locFrom(tok) };
    }
    this.eatKw('rec');
    const name = this.expectUpper('a module name').value;
    if (this.isSym('(')) this.error('Functors are not supported yet');
    if (this.eatSym(':')) this.skipModuleType();
    this.expectSym('=');

    if (this.eatKw('struct')) {
      const items = this.parseStructure(() => this.isKw('end'));
      this.expectKw('end');
      return { kind: 'module', name, items, loc: this.locFrom(tok) };
    }
    if (this.cur().type === 'UIDENT') {
      const target = this.parseModulePath();
      if (this.isSym('(')) this.error('Functors are not supported yet');
      return { kind: 'modulealias', name, target, loc: this.locFrom(tok) };
    }
    return this.unexpected("'struct'");
  }

  /** Skips a signature: either a name or a balanced `sig ... end` block. */
  private skipModuleType(): void {
    if (!this.eatKw('sig')) {
      this.parseModulePath();
      return;
    }
    let depth = 1;
    while (depth > 0) {
      const tok = this.advance();
      if (tok.type === 'EOF') this.error("Expected 'end' to close this signature", tok);
      if (tok.type !== 'KW') continue;
      if (tok.value === 'sig' || tok.value === 'struct' || tok.value === 'begin' || tok.value === 'object') depth++;
      else if (tok.value === 'end') depth--;
    }
  }

  // ── Type declarations ───────────────────────────────────────────────────
  private parseTypeDecl(): TopLevel {
    const tok = this.expectKw('type');
    this.eatKw('nonrec');
    const decls = [this.parseTypeDef()];
    while (this.eatKw('and')) decls.push(this.parseTypeDef());
    return { kind: 'typedecl', decls, loc: this.locFrom(tok) };
  }

  private parseTypeDef(): TypeDef {
    const start = this.cur();
    const params: string[] = [];
    if (this.cur().type === 'TYPEVAR') {
      params.push(this.advance().value);
    } else if (this.isSym('(')) {
      this.advance();
      do {
        if (this.cur().type !== 'TYPEVAR') this.unexpected('a type variable');
        params.push(this.advance().value);
      } while (this.eatSym(','));
      this.expectSym(')');
    }
    const name = this.expectIdent('a type name').value;

    let body: TypeDefBody = { kind: 'abstract' };
    if (this.eatSym('=')) {
      this.eatKw('private');
      const isVariant = this.isSym('|') ||
        (this.cur().type === 'UIDENT' && !this.isSym('.', this.peekTok(1)));
      if (isVariant) {
        this.eatSym('|');
        const constructors: ConstructorDecl[] = [];
        do {
          const ctor = this.expectUpper('a constructor name');
          const arg = this.eatKw('of') ? this.parseType() : undefined;
          constructors.push({ name: ctor.value, arg, loc: this.locFrom(ctor) });
        } while (this.eatSym('|'));
        body = { kind: 'variant', constructors };
      } else if (this.eatSym('{')) {
        const fields: FieldDecl[] = [];
        while (!this.isSym('}')) {
          const fieldStart = this.cur();
          const mutable = this.eatKw('mutable');
          const field = this.expectIdent('a field name').value;
          this.expectSym(':');
          fields.push({ name: field, mutable, type: this.parseType(), loc: this.locFrom(fieldStart) });
          if (!this.eatSym(';')) break;
        }
        this.expectSym('}');
        body = { kind: 'record', fields };
      } else {
        body = { kind: 'alias', type: this.parseType() };
      }
    }
    return { name, params, body, loc: this.locFrom(start) };
  }

  private parseExceptionDecl(): TopLevel {
    const tok = this.expectKw('exception');
    const name = this.expectUpper('an exception name').value;
    const arg = this.eatKw('of') ? this.parseType() : undefined;
    return { kind: 'exceptiondecl', name, arg, loc: this.locFrom(tok) };
  }

  // ── Type expressions ────────────────────────────────────────────────────
  private parseType(): TypeExpr {
    const start = this.cur();
    const param = this.parseTupleType();
    if (!this.eatSym('->')) return param;
    const result = this.parseType();
    return { kind: 'tarrow', param, result, loc: this.locFrom(start) };
  }

  private parseTupleType(): TypeExpr {
    const start = this.cur();
    const first = this.parseAppType();
    if (!this.isSym('*')) return first;
    const elements = [first];
    while (this.eatSym('*')) elements.push(this.parseAppType());
    return { kind: 'ttuple', elements, loc: this.locFrom(start) };
  }

  private startsTypeName(): boolean {
    const tok = this.cur();
    return tok.type === 'IDENT' || (tok.type === 'UIDENT' && this.isSym('.', this.peekTok(1)));
  }

  /** `int`, `Hashtbl.t`. */
  private parseTypeName(): string {
    let name = '';
    while (this.cur().type === 'UIDENT') {
      name += this.advance().value + '.';
      this.expectSym('.');
    }
    return name + this.expectIdent('a type name').value;
  }

  private parseAppType(): TypeExpr {
    const start = this.cur();
    let type = this.parseAtomType();
    // Type constructors are postfix: `int list option`.
    while (this.startsTypeName()) {
      type = { kind: 'tcon', name: this.parseTypeName(), args: [type], loc: this.locFrom(start) };
    }
    return type;
  }

  private parseAtomType(): TypeExpr {
    const tok = this.cur();
    if (tok.type === 'TYPEVAR') {
      this.advance();
      return { kind: 'tvar', name: tok.value, loc: this.locFrom(tok) };
    }
    if (this.eatSym('_')) return { kind: 'tany', loc: this.locFrom(tok) };
    if (this.startsTypeName()) {
      return { kind: 'tcon', name: this.parseTypeName(), args: [], loc: this.locFrom(tok) };
    }
    if (this.eatSym('(')) {
      const args = [this.parseType()];
      while (this.eatSym(',')) args.push(this.parseType());
      this.expectSym(')');
      if (args.length === 1) return args[0];
      if (!this.startsTypeName()) this.unexpected('a type constructor');
      return { kind: 'tcon', name: this.parseTypeName(), args, loc: this.locFrom(tok) };
    }
    if ((this.isSym('~') || this.isSym('?')) && this.peekTok(1).type === 'IDENT') {
      this.error('Labelled and optional arguments are not supported yet');
    }
    return this.unexpected('a type');
  }

  // ── Let bindings ────────────────────────────────────────────────────────
  private parseLetBindings(): { rec: boolean; bindings: LetBinding[] } {
    this.expectKw('let');
    const rec = this.eatKw('rec');
    const bindings = [this.parseBinding()];
    while (this.eatKw('and')) bindings.push(this.parseBinding());
    return { rec, bindings };
  }

  private parseBinding(): LetBinding {
    const start = this.cur();
    let pattern = this.parsePattern();

    // `let f x y = e` is sugar for `let f = fun x y -> e`.
    if (pattern.kind === 'pvar' && this.startsSimplePattern()) {
      const params: Pattern[] = [];
      while (this.startsSimplePattern()) params.push(this.parseSimplePattern());
      const returnType = this.eatSym(':') ? this.parseType() : undefined;
      this.expectSym('=');
      let body = this.parseSeqExpr();
      if (returnType) body = { kind: 'annot', expr: body, type: returnType, loc: body.loc };
      const loc = this.locFrom(start);
      return { pattern, expr: { kind: 'fun', params, body, name: pattern.name, loc }, loc };
    }

    if (this.isSym(':')) {
      this.advance();
      pattern = { kind: 'pannot', pattern, type: this.parseType(), loc: this.locFrom(start) };
    }
    this.expectSym('=');
    const expr = this.parseSeqExpr();
    if (expr.kind === 'fun' && !expr.name) {
      const target = pattern.kind === 'pannot' ? pattern.pattern : pattern;
      if (target.kind === 'pvar') expr.name = target.name;
    }
    return { pattern, expr, loc: this.locFrom(start) };
  }

  private finishLetExpr(start: Token, rec: boolean, bindings: LetBinding[]): Expr {
    this.expectKw('in');
    const body = this.parseSeqExpr();
    return { kind: 'let', rec, bindings, body, loc: this.locFrom(start) };
  }

  // ── Expressions ─────────────────────────────────────────────────────────
  private startsExpr(): boolean {
    const tok = this.cur();
    if (tok.type === 'KW') {
      return EXPR_KEYWORDS.has(tok.value) || ['true', 'false', 'begin', 'for', 'while', 'assert'].includes(tok.value);
    }
    if (tok.type === 'SYM') {
      return ['(', '[', '[|', '{', '-', '-.'].includes(tok.value) || isPrefixOperator(tok);
    }
    return tok.type !== 'EOF';
  }

  /** `e1; e2; ...` */
  private parseSeqExpr(): Expr {
    const start = this.cur();
    const first = this.parseExpr();
    if (!this.isSym(';')) return first;
    const exprs = [first];
    while (this.eatSym(';')) {
      if (!this.startsExpr()) break; // trailing `;`
      exprs.push(this.parseExpr());
    }
    return exprs.length === 1 ? first : { kind: 'sequence', exprs, loc: this.locFrom(start) };
  }

  private parseExpr(): Expr {
    const tok = this.cur();
    if (tok.type === 'KW') {
      switch (tok.value) {
        case 'let': return this.parseLetExpr();
        case 'if': return this.parseIf();
        case 'fun': return this.parseFun();
        case 'function': {
          this.advance();
          return this.functionFromCases(tok, this.parseCases());
        }
        case 'match': {
          this.advance();
          const expr = this.parseSeqExpr();
          this.expectKw('with');
          return { kind: 'match', expr, cases: this.parseCases(), loc: this.locFrom(tok) };
        }
        case 'try': {
          this.advance();
          const expr = this.parseSeqExpr();
          this.expectKw('with');
          return { kind: 'try', expr, cases: this.parseCases(), loc: this.locFrom(tok) };
        }
      }
    }
    return this.parseAssignment();
  }

  private parseLetExpr(): Expr {
    const tok = this.cur();
    const next = this.peekTok(1);
    if (this.isKw('open', next)) {
      this.advance(); this.advance();
      this.eatSym('!');
      const module = this.parseModulePath();
      this.expectKw('in');
      return { kind: 'localopen', module, body: this.parseSeqExpr(), loc: this.locFrom(tok) };
    }
    if (this.isKw('module', next)) this.error('Local modules are not supported yet');
    if (this.isKw('exception', next)) this.error('Local exceptions are not supported yet');
    const { rec, bindings } = this.parseLetBindings();
    return this.finishLetExpr(tok, rec, bindings);
  }

  private parseIf(): Expr {
    const tok = this.expectKw('if');
    const cond = this.parseSeqExpr();
    this.expectKw('then');
    const then = this.parseExpr();
    const otherwise = this.eatKw('else') ? this.parseExpr() : undefined;
    return { kind: 'if', cond, then, else: otherwise, loc: this.locFrom(tok) };
  }

  private parseFun(): Expr {
    const tok = this.expectKw('fun');
    const params: Pattern[] = [];
    while (this.startsSimplePattern()) params.push(this.parseSimplePattern());
    if (params.length === 0) this.unexpected('a parameter');
    const returnType = this.eatSym(':') ? this.parseType() : undefined;
    this.expectSym('->');
    let body = this.parseSeqExpr();
    if (returnType) body = { kind: 'annot', expr: body, type: returnType, loc: body.loc };
    return { kind: 'fun', params, body, loc: this.locFrom(tok) };
  }

  /** `function cases` is `fun x -> match x with cases`. */
  private functionFromCases(start: Token, cases: MatchCase[]): Expr {
    const loc = this.locFrom(start);
    const arg = 'function'; // a reserved word, so it cannot clash with a user name
    return {
      kind: 'fun',
      params: [{ kind: 'pvar', name: arg, loc }],
      body: { kind: 'match', expr: { kind: 'var', name: arg, loc }, cases, loc },
      loc,
    };
  }

  private parseCases(): MatchCase[] {
    this.eatSym('|');
    const cases: MatchCase[] = [];
    do {
      const pattern = this.parsePattern();
      const guard = this.eatKw('when') ? this.parseSeqExpr() : undefined;
      this.expectSym('->');
      cases.push({ pattern, guard, body: this.parseSeqExpr() });
    } while (this.eatSym('|'));
    return cases;
  }

  /** `r := e`, `e.f <- e`, `e.(i) <- e` */
  private parseAssignment(): Expr {
    const start = this.cur();
    const left = this.parseTuple();
    if (this.eatSym(':=')) {
      const right = this.parseExpr();
      return { kind: 'binop', op: ':=', left, right, loc: this.locFrom(start) };
    }
    if (this.isSym('<-')) {
      const arrow = this.advance();
      const value = this.parseExpr();
      const loc = this.locFrom(start);
      if (left.kind === 'field') return { kind: 'setfield', expr: left.expr, field: left.field, value, loc };
      if (left.kind === 'index' && left.target === 'array') {
        return { kind: 'setindex', expr: left.expr, index: left.index, value, loc };
      }
      if (left.kind === 'index') this.error('Strings are immutable: use Bytes to modify characters', arrow);
      this.error("The left-hand side of '<-' must be a record field or an array element", arrow);
    }
    return left;
  }

  private parseTuple(): Expr {
    const start = this.cur();
    const first = this.parseBinary(0);
    if (!this.isSym(',')) return first;
    const elements = [first];
    while (this.eatSym(',')) elements.push(this.parseOperand(0));
    return { kind: 'tuple', elements, loc: this.locFrom(start) };
  }

  /** A right-hand operand: `1 + if c then a else b` is legal OCaml. */
  private parseOperand(minPrec: number): Expr {
    const tok = this.cur();
    if (tok.type === 'KW' && EXPR_KEYWORDS.has(tok.value)) return this.parseExpr();
    return this.parseBinary(minPrec);
  }

  private parseBinary(minPrec: number): Expr {
    const start = this.cur();
    let left = this.parseUnary();
    for (;;) {
      const info = infixInfo(this.cur());
      if (!info || info.prec < minPrec) return left;
      const op = this.advance().value;
      const right = this.parseOperand(info.right ? info.prec : info.prec + 1);
      const loc = this.locFrom(start);
      switch (op) {
        case '::': left = { kind: 'cons', head: left, tail: right, loc }; break;
        case '|>': left = { kind: 'app', func: right, args: [left], loc }; break;
        case '@@': left = { kind: 'app', func: left, args: [right], loc }; break;
        case 'or': left = { kind: 'binop', op: '||', left, right, loc }; break;
        case '&': left = { kind: 'binop', op: '&&', left, right, loc }; break;
        default: left = { kind: 'binop', op, left, right, loc };
      }
    }
  }

  private parseUnary(): Expr {
    const tok = this.cur();
    if (tok.type === 'SYM' && ['-', '-.', '~-', '~-.', '+', '+.'].includes(tok.value)) {
      this.advance();
      const expr = this.parseUnary();
      if (tok.value[0] === '+') return expr;
      const loc = this.locFrom(tok);
      if (expr.kind === 'literal' && typeof expr.value === 'number' && (expr.type === 'float' || !tok.value.endsWith('.'))) {
        return { ...expr, value: -expr.value, loc };
      }
      return { kind: 'unary', op: tok.value.endsWith('.') ? '-.' : '-', expr, loc };
    }
    return this.parseApplication();
  }

  private startsArgument(): boolean {
    const tok = this.cur();
    switch (tok.type) {
      case 'INT': case 'FLOAT': case 'STRING': case 'CHAR': case 'IDENT': case 'UIDENT':
        return true;
      case 'KW':
        return tok.value === 'true' || tok.value === 'false' || tok.value === 'begin';
      case 'SYM':
        return ['(', '[', '[|', '{'].includes(tok.value) || isPrefixOperator(tok);
      default:
        return false;
    }
  }

  private parseApplication(): Expr {
    const start = this.cur();
    if (this.eatKw('assert')) {
      return { kind: 'assert', expr: this.parseSimple(), loc: this.locFrom(start) };
    }
    const head = this.parseSimple();

    if ((this.isSym('~') || this.isSym('?')) && this.peekTok(1).type === 'IDENT') {
      this.error('Labelled and optional arguments are not supported yet');
    }
    if (!this.startsArgument()) return head;

    // A constructor takes exactly one argument: `Some x`, `Node (l, v, r)`.
    if (head.kind === 'constructor' && head.arg === undefined) {
      const arg = this.parseSimple();
      return { ...head, arg, loc: this.locFrom(start) };
    }

    const args: Expr[] = [];
    while (this.startsArgument()) args.push(this.parseSimple());
    if ((this.isSym('~') || this.isSym('?')) && this.peekTok(1).type === 'IDENT') {
      this.error('Labelled and optional arguments are not supported yet');
    }
    return { kind: 'app', func: head, args, loc: this.locFrom(start) };
  }

  /** An atom followed by field and index accesses. */
  private parseSimple(): Expr {
    const start = this.cur();
    let expr = this.parseAtom();
    while (this.isSym('.')) {
      const next = this.peekTok(1);
      if (next.type === 'IDENT') {
        this.advance(); this.advance();
        expr = { kind: 'field', expr, field: next.value, loc: this.locFrom(start) };
      } else if (next.type === 'UIDENT') {
        // `r.M.field`: the module path only disambiguates the field.
        this.advance();
        this.parseModulePath();
        this.expectSym('.');
        const field = this.expectIdent('a field name').value;
        expr = { kind: 'field', expr, field, loc: this.locFrom(start) };
      } else if (this.isSym('(', next)) {
        this.advance(); this.advance();
        const index = this.parseSeqExpr();
        this.expectSym(')');
        expr = { kind: 'index', target: 'array', expr, index, loc: this.locFrom(start) };
      } else if (this.isSym('[', next)) {
        this.advance(); this.advance();
        const index = this.parseSeqExpr();
        this.expectSym(']');
        expr = { kind: 'index', target: 'string', expr, index, loc: this.locFrom(start) };
      } else {
        this.advance();
        this.unexpected('a field name');
      }
    }
    return expr;
  }

  private parseAtom(): Expr {
    const tok = this.cur();
    switch (tok.type) {
      case 'INT':
        this.advance();
        return { kind: 'literal', type: 'int', value: Number(tok.value), loc: this.locFrom(tok) };
      case 'FLOAT':
        this.advance();
        return { kind: 'literal', type: 'float', value: Number(tok.value), loc: this.locFrom(tok) };
      case 'STRING':
        this.advance();
        return { kind: 'literal', type: 'string', value: tok.value, loc: this.locFrom(tok) };
      case 'CHAR':
        this.advance();
        return { kind: 'literal', type: 'char', value: tok.value, loc: this.locFrom(tok) };
      case 'IDENT':
        this.advance();
        return { kind: 'var', name: tok.value, loc: this.locFrom(tok) };
      case 'UIDENT':
        return this.parseCapitalized();
      case 'KW':
        return this.parseKeywordAtom();
      case 'SYM':
        return this.parseSymbolAtom();
      default:
        return this.unexpected('an expression');
    }
  }

  /** `Constr`, `M.x`, `M.Constr`, `M.(e)`. */
  private parseCapitalized(): Expr {
    const start = this.cur();
    const path = [this.advance().value];
    // `Stdlib.compare` is `compare`: the initially opened module adds no prefix.
    if (path[0] === 'Stdlib' && this.isSym('.')) {
      const next = this.peekTok(1);
      if (next.type === 'IDENT') {
        this.advance(); this.advance();
        return { kind: 'var', name: next.value, loc: this.locFrom(start) };
      }
      if (next.type === 'UIDENT') {
        this.advance();
        return this.parseCapitalized();
      }
    }
    while (this.isSym('.')) {
      const next = this.peekTok(1);
      if (next.type === 'UIDENT') {
        this.advance(); this.advance();
        path.push(next.value);
      } else if (next.type === 'IDENT') {
        this.advance(); this.advance();
        return { kind: 'var', name: `${path.join('.')}.${next.value}`, loc: this.locFrom(start) };
      } else if (this.isSym('(', next)) {
        this.advance(); this.advance();
        const body: Expr = this.isSym(')') ? { kind: 'unit', loc: this.cur() } : this.parseSeqExpr();
        this.expectSym(')');
        return { kind: 'localopen', module: path.join('.'), body, loc: this.locFrom(start) };
      } else if (this.isSym('[', next) || this.isSym('[|', next) || this.isSym('{', next)) {
        this.advance();
        const body = this.parseAtom();
        return { kind: 'localopen', module: path.join('.'), body, loc: this.locFrom(start) };
      } else {
        this.advance();
        this.unexpected('a name');
      }
    }
    // Constructors live in a single namespace: the module path is dropped.
    return { kind: 'constructor', name: path[path.length - 1], loc: this.locFrom(start) };
  }

  private parseKeywordAtom(): Expr {
    const tok = this.cur();
    switch (tok.value) {
      case 'true': case 'false':
        this.advance();
        return { kind: 'literal', type: 'bool', value: tok.value === 'true', loc: this.locFrom(tok) };
      case 'begin': {
        this.advance();
        if (this.eatKw('end')) return { kind: 'unit', loc: this.locFrom(tok) };
        const expr = this.parseSeqExpr();
        this.expectKw('end');
        return expr;
      }
      case 'for': {
        this.advance();
        const name = this.isSym('_') ? this.advance().value : this.expectIdent('a loop variable').value;
        this.expectSym('=');
        const start = this.parseSeqExpr();
        const up = this.isKw('to');
        if (!this.eatKw('to') && !this.eatKw('downto')) this.unexpected("'to' or 'downto'");
        const end = this.parseSeqExpr();
        this.expectKw('do');
        const body = this.parseSeqExpr();
        this.expectKw('done');
        return { kind: 'for', var: name, start, end, up, body, loc: this.locFrom(tok) };
      }
      case 'while': {
        this.advance();
        const cond = this.parseSeqExpr();
        this.expectKw('do');
        const body = this.parseSeqExpr();
        this.expectKw('done');
        return { kind: 'while', cond, body, loc: this.locFrom(tok) };
      }
      default:
        return this.unexpected('an expression');
    }
  }

  private parseSymbolAtom(): Expr {
    const tok = this.cur();

    if (isPrefixOperator(tok)) {
      this.advance();
      const operand = this.parseAtom();
      const func: Expr = { kind: 'var', name: tok.value, loc: this.locFrom(tok) };
      return { kind: 'app', func, args: [operand], loc: this.locFrom(tok) };
    }

    switch (tok.value) {
      case '(': {
        this.advance();
        if (this.eatSym(')')) return { kind: 'unit', loc: this.locFrom(tok) };
        // Operator section: ( + )
        if (isOperatorName(this.cur()) && this.isSym(')', this.peekTok(1))) {
          const op = this.advance().value;
          this.advance();
          return { kind: 'var', name: op === 'or' ? '||' : op === '&' ? '&&' : op, loc: this.locFrom(tok) };
        }
        const expr = this.parseSeqExpr();
        if (this.eatSym(':')) {
          const type = this.parseType();
          this.expectSym(')');
          return { kind: 'annot', expr, type, loc: this.locFrom(tok) };
        }
        this.expectSym(')');
        return expr;
      }
      case '[': {
        this.advance();
        const elements = this.parseElements(']');
        return { kind: 'list', elements, loc: this.locFrom(tok) };
      }
      case '[|': {
        this.advance();
        const elements = this.parseElements('|]');
        return { kind: 'array', elements, loc: this.locFrom(tok) };
      }
      case '{':
        return this.parseRecord();
      default:
        return this.unexpected('an expression');
    }
  }

  /** `e1; e2; ...` up to and including the closing symbol. */
  private parseElements(close: string): Expr[] {
    const elements: Expr[] = [];
    while (!this.isSym(close)) {
      elements.push(this.parseExpr());
      if (!this.eatSym(';')) break;
    }
    this.expectSym(close);
    return elements;
  }

  /** A field label, possibly qualified (`M.x`); the module path is dropped. */
  private parseFieldLabel(): string {
    while (this.cur().type === 'UIDENT') {
      this.advance();
      this.expectSym('.');
    }
    return this.expectIdent('a field name').value;
  }

  private parseRecord(): Expr {
    const start = this.expectSym('{');

    // `{ e with ... }` or `{ field ...`: look past a label to tell them apart.
    const saved = this.pos;
    let isField = false;
    if (this.cur().type === 'IDENT' || this.cur().type === 'UIDENT') {
      try {
        this.parseFieldLabel();
        isField = this.isSym('=') || this.isSym(';') || this.isSym('}');
      } catch {
        isField = false;
      }
    }
    this.pos = saved;

    let base: Expr | undefined;
    if (!isField) {
      base = this.parseSimple();
      this.expectKw('with');
    }

    const fields: { name: string; value: Expr }[] = [];
    while (!this.isSym('}')) {
      const labelTok = this.cur();
      const name = this.parseFieldLabel();
      // `{ x; y }` is short for `{ x = x; y = y }`.
      const value: Expr = this.eatSym('=')
        ? this.parseExpr()
        : { kind: 'var', name, loc: this.locFrom(labelTok) };
      fields.push({ name, value });
      if (!this.eatSym(';')) break;
    }
    this.expectSym('}');
    return { kind: 'record', fields, base, loc: this.locFrom(start) };
  }

  // ── Patterns ────────────────────────────────────────────────────────────
  //   p as x  <  p | q  <  p, q  <  p :: q  <  Constr p  <  simple
  private parsePattern(): Pattern {
    const start = this.cur();
    let pattern = this.parseOrPattern();
    while (this.eatKw('as')) {
      const name = this.expectIdent('a variable name').value;
      pattern = { kind: 'palias', pattern, name, loc: this.locFrom(start) };
    }
    return pattern;
  }

  private parseOrPattern(): Pattern {
    const start = this.cur();
    let left = this.parseTuplePattern();
    while (this.eatSym('|')) {
      const right = this.parseTuplePattern();
      left = { kind: 'por', left, right, loc: this.locFrom(start) };
    }
    return left;
  }

  private parseTuplePattern(): Pattern {
    const start = this.cur();
    const first = this.parseConsPattern();
    if (!this.isSym(',')) return first;
    const elements = [first];
    while (this.eatSym(',')) elements.push(this.parseConsPattern());
    return { kind: 'ptuple', elements, loc: this.locFrom(start) };
  }

  private parseConsPattern(): Pattern {
    const start = this.cur();
    const head = this.parseConstructorPattern();
    if (!this.eatSym('::')) return head;
    const tail = this.parseConsPattern();
    return { kind: 'pcons', head, tail, loc: this.locFrom(start) };
  }

  private parseConstructorPattern(): Pattern {
    const start = this.cur();
    if (start.type !== 'UIDENT') return this.parseSimplePattern();
    const name = this.parseConstructorName();
    const arg = this.startsSimplePattern() ? this.parseSimplePattern() : undefined;
    return { kind: 'pconstructor', name, arg, loc: this.locFrom(start) };
  }

  /** `Constr` or `M.Constr`; the module path is dropped. */
  private parseConstructorName(): string {
    let name = this.expectUpper('a constructor name').value;
    while (this.isSym('.') && this.peekTok(1).type === 'UIDENT') {
      this.advance();
      name = this.advance().value;
    }
    return name;
  }

  private startsSimplePattern(): boolean {
    const tok = this.cur();
    switch (tok.type) {
      case 'INT': case 'FLOAT': case 'STRING': case 'CHAR': case 'IDENT': case 'UIDENT':
        return true;
      case 'KW':
        return tok.value === 'true' || tok.value === 'false';
      case 'SYM':
        if (tok.value === '-' || tok.value === '-.') {
          const next = this.peekTok(1);
          return next.type === 'INT' || next.type === 'FLOAT';
        }
        if ((tok.value === '~' || tok.value === '?') && ['IDENT', 'SYM'].includes(this.peekTok(1).type)) {
          this.error('Labelled and optional arguments are not supported yet');
        }
        return ['_', '(', '[', '[|', '{'].includes(tok.value);
      default:
        return false;
    }
  }

  private parseSimplePattern(): Pattern {
    const tok = this.cur();
    switch (tok.type) {
      case 'IDENT':
        this.advance();
        return { kind: 'pvar', name: tok.value, loc: this.locFrom(tok) };
      case 'UIDENT': {
        const name = this.parseConstructorName();
        return { kind: 'pconstructor', name, loc: this.locFrom(tok) };
      }
      case 'INT':
        this.advance();
        return { kind: 'pliteral', type: 'int', value: Number(tok.value), loc: this.locFrom(tok) };
      case 'FLOAT':
        this.advance();
        return { kind: 'pliteral', type: 'float', value: Number(tok.value), loc: this.locFrom(tok) };
      case 'STRING':
        this.advance();
        return { kind: 'pliteral', type: 'string', value: tok.value, loc: this.locFrom(tok) };
      case 'CHAR': {
        this.advance();
        if (this.eatSym('..')) {
          if (this.cur().type !== 'CHAR') this.unexpected('a character');
          const high = this.advance().value;
          return { kind: 'prange', low: tok.value, high, loc: this.locFrom(tok) };
        }
        return { kind: 'pliteral', type: 'char', value: tok.value, loc: this.locFrom(tok) };
      }
      case 'KW':
        if (tok.value === 'true' || tok.value === 'false') {
          this.advance();
          return { kind: 'pliteral', type: 'bool', value: tok.value === 'true', loc: this.locFrom(tok) };
        }
        return this.unexpected('a pattern');
      case 'SYM':
        break;
      default:
        return this.unexpected('a pattern');
    }

    switch (tok.value) {
      case '_':
        this.advance();
        return { kind: 'pwild', loc: this.locFrom(tok) };
      case '-': case '-.': {
        this.advance();
        const num = this.cur();
        if (num.type !== 'INT' && num.type !== 'FLOAT') this.unexpected('a number');
        this.advance();
        return {
          kind: 'pliteral', type: num.type === 'INT' ? 'int' : 'float',
          value: -Number(num.value), loc: this.locFrom(tok),
        };
      }
      case '(': {
        this.advance();
        if (this.eatSym(')')) return { kind: 'punit', loc: this.locFrom(tok) };
        // Operator name: let ( + ) a b = ...
        if (isOperatorName(this.cur()) && this.isSym(')', this.peekTok(1))) {
          const op = this.advance().value;
          this.advance();
          return { kind: 'pvar', name: op, loc: this.locFrom(tok) };
        }
        const pattern = this.parsePattern();
        if (this.eatSym(':')) {
          const type = this.parseType();
          this.expectSym(')');
          return { kind: 'pannot', pattern, type, loc: this.locFrom(tok) };
        }
        this.expectSym(')');
        return pattern;
      }
      case '[': case '[|': {
        this.advance();
        const close = tok.value === '[' ? ']' : '|]';
        const elements: Pattern[] = [];
        while (!this.isSym(close)) {
          elements.push(this.parsePattern());
          if (!this.eatSym(';')) break;
        }
        this.expectSym(close);
        return { kind: tok.value === '[' ? 'plist' : 'parray', elements, loc: this.locFrom(tok) };
      }
      case '{': {
        this.advance();
        const fields: { name: string; pattern: Pattern }[] = [];
        while (!this.isSym('}')) {
          if (this.eatSym('_')) break; // `{ x; _ }` ignores the other fields
          const labelTok = this.cur();
          const name = this.parseFieldLabel();
          const pattern: Pattern = this.eatSym('=')
            ? this.parsePattern()
            : { kind: 'pvar', name, loc: this.locFrom(labelTok) };
          fields.push({ name, pattern });
          if (!this.eatSym(';')) break;
        }
        this.expectSym('}');
        return { kind: 'precord', fields, loc: this.locFrom(tok) };
      }
      default:
        return this.unexpected('a pattern');
    }
  }
}
