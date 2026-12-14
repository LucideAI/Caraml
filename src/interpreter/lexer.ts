import { ParseError } from './types';
import type { Token, TokenType } from './types';

/** Every OCaml reserved word, so that none can be used as an identifier. */
const KEYWORDS = new Set([
  'and', 'as', 'assert', 'asr', 'begin', 'class', 'constraint', 'do', 'done', 'downto',
  'else', 'end', 'exception', 'external', 'false', 'for', 'fun', 'function', 'functor',
  'if', 'in', 'include', 'inherit', 'initializer', 'land', 'lazy', 'let', 'lor', 'lsl',
  'lsr', 'lxor', 'match', 'method', 'mod', 'module', 'mutable', 'new', 'nonrec', 'object',
  'of', 'open', 'or', 'private', 'rec', 'sig', 'struct', 'then', 'to', 'true', 'try',
  'type', 'val', 'virtual', 'when', 'while', 'with',
]);

// OCaml manual, "Lexical conventions": an infix symbol starts with one of these...
const INFIX_START = '$&*+-/=>@^|%<';
// ...and continues with any operator character.
const OPERATOR_CHARS = '~!?$&*+-/=>@^|%<:.';

const isDigit = (ch: string) => ch >= '0' && ch <= '9';
const isIdentStart = (ch: string) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
const isIdentChar = (ch: string) => isIdentStart(ch) || isDigit(ch) || ch === "'";

export class Lexer {
  private source: string;
  private pos = 0;
  private line = 1;
  private column = 1;
  private tokens: Token[] = [];

  constructor(source: string) {
    this.source = source;
  }

  tokenize(): Token[] {
    this.tokens = [];
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.pos >= this.source.length) break;
      this.readToken();
    }
    this.tokens.push({
      type: 'EOF', value: '',
      line: this.line, column: this.column, endLine: this.line, endColumn: this.column,
    });
    return this.tokens;
  }

  // ── Cursor ──────────────────────────────────────────────────────────────
  private peek(offset = 0): string {
    const p = this.pos + offset;
    return p < this.source.length ? this.source[p] : '\0';
  }

  private advance(): string {
    const ch = this.source[this.pos++];
    if (ch === '\n') {
      this.line++;
      this.column = 1;
    } else {
      this.column++;
    }
    return ch;
  }

  private error(message: string, line = this.line, column = this.column): never {
    throw new ParseError(message, line, column);
  }

  // ── Whitespace and comments ─────────────────────────────────────────────
  private skipWhitespaceAndComments(): void {
    while (this.pos < this.source.length) {
      const ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
        this.advance();
      } else if (ch === '(' && this.peek(1) === '*' && this.peek(2) !== ')') {
        this.skipComment();
      } else {
        break;
      }
    }
  }

  /** Comments nest, and string literals inside them are skipped as strings. */
  private skipComment(): void {
    const startLine = this.line;
    const startColumn = this.column;
    this.advance(); this.advance(); // (*
    let depth = 1;
    while (depth > 0) {
      if (this.pos >= this.source.length) this.error('Comment not terminated', startLine, startColumn);
      const ch = this.peek();
      if (ch === '(' && this.peek(1) === '*') {
        this.advance(); this.advance();
        depth++;
      } else if (ch === '*' && this.peek(1) === ')') {
        this.advance(); this.advance();
        depth--;
      } else if (ch === '"') {
        this.readStringBody(startLine, startColumn);
      } else if (ch === "'" && this.peek(1) === '"' && this.peek(2) === "'") {
        this.advance(); this.advance(); this.advance(); // the char literal '"'
      } else {
        this.advance();
      }
    }
  }

  // ── Tokens ──────────────────────────────────────────────────────────────
  private push(type: TokenType, value: string, line: number, column: number): void {
    this.tokens.push({ type, value, line, column, endLine: this.line, endColumn: this.column });
  }

  private readToken(): void {
    const ch = this.peek();
    const line = this.line;
    const column = this.column;

    if (ch === '"') {
      this.push('STRING', this.readStringBody(line, column), line, column);
      return;
    }

    if (ch === "'") {
      // 'x' or '\n' is a character; 'a is a type variable.
      const isChar = this.peek(1) === '\\' || (this.peek(1) !== '\0' && this.peek(2) === "'");
      if (isChar) {
        this.push('CHAR', this.readChar(line, column), line, column);
        return;
      }
      if (isIdentStart(this.peek(1))) {
        this.advance();
        this.push('TYPEVAR', "'" + this.readWhile(isIdentChar), line, column);
        return;
      }
      this.error("Unexpected character: '''");
    }

    if (isDigit(ch)) {
      this.readNumber(line, column);
      return;
    }

    if (isIdentStart(ch)) {
      const word = this.readWhile(isIdentChar);
      if (word === '_') this.push('SYM', '_', line, column);
      else if (KEYWORDS.has(word)) this.push('KW', word, line, column);
      else if (word[0] >= 'A' && word[0] <= 'Z') this.push('UIDENT', word, line, column);
      else this.push('IDENT', word, line, column);
      return;
    }

    this.push('SYM', this.readSymbol(), line, column);
  }

  private readWhile(pred: (ch: string) => boolean): string {
    const start = this.pos;
    while (this.pos < this.source.length && pred(this.source[this.pos])) this.advance();
    return this.source.slice(start, this.pos);
  }

  private readSymbol(): string {
    const ch = this.advance();
    const next = this.peek();

    switch (ch) {
      case '(': case ')': case ']': case '{': case '}': case ',': case '#':
        return ch;
      case '[':
        if (next === '|') { this.advance(); return '[|'; }
        return '[';
      case ';':
        if (next === ';') { this.advance(); return ';;'; }
        return ';';
      case '.':
        if (next === '.') { this.advance(); return '..'; }
        return '.';
      case ':':
        if (next === ':') { this.advance(); return '::'; }
        if (next === '=') { this.advance(); return ':='; }
        return ':';
      case '|':
        if (next === ']') { this.advance(); return '|]'; }
        break;
      case '`':
        this.error('Polymorphic variants are not supported yet', this.line, this.column - 1);
    }

    if (ch === '!' || ch === '?' || ch === '~' || INFIX_START.includes(ch)) {
      return ch + this.readWhile((c) => OPERATOR_CHARS.includes(c));
    }
    return this.error(`Unexpected character: '${ch}'`, this.line, this.column - 1);
  }

  // ── Literals ────────────────────────────────────────────────────────────
  private readNumber(line: number, column: number): void {
    const isDigitOrUnderscore = (c: string) => isDigit(c) || c === '_';
    const radixes: Record<string, number> = { x: 16, o: 8, b: 2 };
    const radix = this.peek() === '0' ? radixes[this.peek(1).toLowerCase()] : undefined;
    if (radix) {
      this.advance(); this.advance();
      const digits = this.readWhile((c) => /[0-9a-fA-F_]/.test(c)).replace(/_/g, '');
      const value = parseInt(digits, radix);
      if (digits === '' || Number.isNaN(value)) this.error('Invalid integer literal', line, column);
      this.push('INT', String(value), line, column);
      return;
    }

    let text = this.readWhile(isDigitOrUnderscore);
    let isFloat = false;
    if (this.peek() === '.' && this.peek(1) !== '.') {
      isFloat = true;
      text += this.advance() + this.readWhile(isDigitOrUnderscore);
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      const sign = this.peek(1) === '+' || this.peek(1) === '-' ? 1 : 0;
      if (isDigit(this.peek(1 + sign))) {
        isFloat = true;
        text += this.advance();
        if (sign) text += this.advance();
        text += this.readWhile(isDigitOrUnderscore);
      }
    }
    this.push(isFloat ? 'FLOAT' : 'INT', text.replace(/_/g, ''), line, column);
  }

  /** Reads one escape sequence; the backslash has already been consumed. */
  private readEscape(): string {
    const esc = this.advance();
    switch (esc) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'b': return '\b';
      case ' ': return ' ';
      case '\\': case '"': case "'": return esc;
      case 'x': {
        const hex = this.advance() + this.advance();
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.error('Invalid \\x escape');
        return String.fromCharCode(parseInt(hex, 16));
      }
      default:
        if (isDigit(esc)) {
          const dec = esc + this.advance() + this.advance();
          if (!/^[0-9]{3}$/.test(dec) || Number(dec) > 255) this.error('Invalid decimal escape');
          return String.fromCharCode(Number(dec));
        }
        return '\\' + esc;
    }
  }

  private readStringBody(startLine: number, startColumn: number): string {
    this.advance(); // opening "
    let value = '';
    for (;;) {
      if (this.pos >= this.source.length) this.error('String literal not terminated', startLine, startColumn);
      const ch = this.advance();
      if (ch === '"') return value;
      if (ch !== '\\') {
        value += ch;
      } else if (this.peek() === '\n') {
        // A backslash at the end of a line skips the newline and leading blanks.
        this.advance();
        this.readWhile((c) => c === ' ' || c === '\t');
      } else {
        value += this.readEscape();
      }
    }
  }

  private readChar(line: number, column: number): string {
    this.advance(); // opening '
    const value = this.peek() === '\\' ? (this.advance(), this.readEscape()) : this.advance();
    if (this.peek() !== "'") this.error('Character literal not terminated', line, column);
    this.advance();
    return value;
  }
}
