import type { TypeDef, TypeDefBody, TypeExpr } from './types';

// ══════════════════════════════════════════════════════════════════════════════
// Text formatting that must match OCaml byte for byte: floats, Printf, types.
// ══════════════════════════════════════════════════════════════════════════════

function nonFinite(x: number): string | null {
  if (Number.isNaN(x)) return 'nan';
  if (x === Infinity) return 'inf';
  if (x === -Infinity) return '-inf';
  return null;
}

function exponent(e: number): string {
  return (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
}

/** C's `%.{precision}g`. */
export function formatG(x: number, precision: number): string {
  const special = nonFinite(x);
  if (special) return special;
  const p = Math.max(1, precision);
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  const [mantissa, expText] = x.toExponential(p - 1).split('e');
  const exp = Number(expText);
  const trim = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
  if (exp < -4 || exp >= p) return trim(mantissa) + 'e' + exponent(exp);
  return trim(x.toFixed(p - 1 - exp));
}

/** C's `%.{precision}e`. */
function formatE(x: number, precision: number): string {
  const special = nonFinite(x);
  if (special) return special;
  const [mantissa, expText] = x.toExponential(precision).split('e');
  return mantissa + 'e' + exponent(Number(expText));
}

function formatF(x: number, precision: number): string {
  return nonFinite(x) ?? x.toFixed(Math.min(precision, 100));
}

/** OCaml's `valid_float_lexem`: `3` becomes `3.` so the text reads as a float. */
function asFloatLexeme(s: string): string {
  return /^-?\d+$/.test(s) ? s + '.' : s;
}

/** `string_of_float` and `print_float`. */
export function stringOfFloat(x: number): string {
  return asFloatLexeme(formatG(x, 12));
}

/** How the toplevel prints a float: the shortest of 12, 15, 17 digits that round-trips. */
export function displayFloat(x: number): string {
  for (const precision of [12, 15]) {
    const s = formatG(x, precision);
    if (Number(s) === x) return asFloatLexeme(s);
  }
  return asFloatLexeme(formatG(x, 17));
}

/** OCaml's `String.escaped`, used for `%S` and for displaying string values. */
export function escapeString(s: string, quote: '"' | "'" = '"'): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === quote) out += '\\' + quote;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\b') out += '\\b';
    else if (code < 32 || code === 127) out += '\\' + String(code).padStart(3, '0');
    else out += ch;
  }
  return out;
}

// ── Printf ──────────────────────────────────────────────────────────────────
export type PrintfArg =
  | { tag: 'int'; value: number }
  | { tag: 'float'; value: number }
  | { tag: 'string'; value: string }
  | { tag: 'char'; value: string }
  | { tag: 'bool'; value: boolean };

interface Conversion { flags: string; width?: number; precision?: number; type: string }
type FormatPiece = string | Conversion;

const CONVERSION = /%([-+ 0#]*)(\d+)?(?:\.(\d+))?([a-zA-Z%!,@])/g;
const EXPECTED: Record<string, PrintfArg['tag']> = {
  d: 'int', i: 'int', u: 'int', x: 'int', X: 'int', o: 'int',
  s: 'string', S: 'string', c: 'char', C: 'char',
  f: 'float', F: 'float', e: 'float', E: 'float', g: 'float', G: 'float',
  b: 'bool', B: 'bool',
};

export class FormatError extends Error {}

/** The types of the arguments a format string expects, in order. */
export function formatArgumentTypes(format: string): PrintfArg['tag'][] {
  return parseFormat(format).flatMap((piece) => (typeof piece === 'string' ? [] : [EXPECTED[piece.type]]));
}

/** Splits a format string into literal text and conversions. */
export function parseFormat(format: string): FormatPiece[] {
  const pieces: FormatPiece[] = [];
  let last = 0;
  for (const m of format.matchAll(CONVERSION)) {
    const index = m.index ?? 0;
    if (index > last) pieces.push(format.slice(last, index));
    last = index + m[0].length;
    const type = m[4];
    if (type === '%') pieces.push('%');
    else if (type === '@') pieces.push('@');
    else if (type === '!' || type === ',') continue; // flush, no-op separator
    else if (EXPECTED[type]) {
      pieces.push({
        flags: m[1],
        width: m[2] === undefined ? undefined : Number(m[2]),
        precision: m[3] === undefined ? undefined : Number(m[3]),
        type,
      });
    } else {
      throw new FormatError(`Printf: the conversion %${type} is not supported`);
    }
  }
  if (last < format.length) pieces.push(format.slice(last));
  return pieces;
}

export function countFormatArgs(pieces: FormatPiece[]): number {
  return pieces.filter((p) => typeof p !== 'string').length;
}

function pad(text: string, conv: Conversion, numeric: boolean): string {
  if (conv.width === undefined || text.length >= conv.width) return text;
  if (conv.flags.includes('-')) return text.padEnd(conv.width);
  if (numeric && conv.flags.includes('0')) {
    const sign = /^[-+ ]/.test(text) ? text[0] : '';
    return sign + text.slice(sign.length).padStart(conv.width - sign.length, '0');
  }
  return text.padStart(conv.width);
}

function withSign(text: string, value: number, conv: Conversion): string {
  if (value < 0 || Object.is(value, -0)) return text;
  if (conv.flags.includes('+')) return '+' + text;
  if (conv.flags.includes(' ')) return ' ' + text;
  return text;
}

function convert(conv: Conversion, arg: PrintfArg): string {
  const expected = EXPECTED[conv.type];
  if (arg.tag !== expected) {
    throw new FormatError(`Printf: %${conv.type} expects a value of type ${expected}, not ${arg.tag}`);
  }
  switch (arg.tag) {
    case 'int': {
      const n = arg.value;
      if (conv.type === 'x' || conv.type === 'X' || conv.type === 'o') {
        const unsigned = n < 0 ? BigInt.asUintN(63, BigInt(n)) : BigInt(n);
        const digits = unsigned.toString(conv.type === 'o' ? 8 : 16);
        return pad(conv.type === 'X' ? digits.toUpperCase() : digits, conv, true);
      }
      return pad(withSign(String(n), n, conv), conv, true);
    }
    case 'float': {
      const x = arg.value;
      const lower = conv.type.toLowerCase();
      const body = lower === 'f' ? formatF(x, conv.precision ?? 6)
        : lower === 'e' ? formatE(x, conv.precision ?? 6)
        : formatG(x, conv.precision ?? 6);
      const text = conv.type === 'F' ? asFloatLexeme(formatG(x, conv.precision ?? 12)) : body;
      return pad(withSign(conv.type === 'E' || conv.type === 'G' ? text.toUpperCase() : text, x, conv), conv, true);
    }
    case 'string':
      return pad(conv.type === 'S' ? `"${escapeString(arg.value)}"` : arg.value, conv, false);
    case 'char':
      return pad(conv.type === 'C' ? `'${escapeString(arg.value, "'")}'` : arg.value, conv, false);
    case 'bool':
      return pad(String(arg.value), conv, false);
  }
}

export function renderFormat(pieces: FormatPiece[], args: PrintfArg[]): string {
  let i = 0;
  return pieces.map((p) => (typeof p === 'string' ? p : convert(p, args[i++]))).join('');
}

// ── Types ───────────────────────────────────────────────────────────────────
/** Prints a type expression the way OCaml does. */
export function typeToString(type: TypeExpr): string {
  switch (type.kind) {
    case 'tvar': return type.name;
    case 'tany': return '_';
    case 'tarrow': {
      const param = typeToString(type.param);
      return `${type.param.kind === 'tarrow' ? `(${param})` : param} -> ${typeToString(type.result)}`;
    }
    case 'ttuple':
      return type.elements
        .map((e) => (e.kind === 'tarrow' || e.kind === 'ttuple' ? `(${typeToString(e)})` : typeToString(e)))
        .join(' * ');
    case 'tcon': {
      if (type.args.length === 0) return type.name;
      if (type.args.length === 1) {
        const arg = type.args[0];
        const text = typeToString(arg);
        return `${arg.kind === 'tarrow' || arg.kind === 'ttuple' ? `(${text})` : text} ${type.name}`;
      }
      return `(${type.args.map(typeToString).join(', ')}) ${type.name}`;
    }
  }
}

export function typeDefBodyToString(body: TypeDefBody): string {
  switch (body.kind) {
    case 'variant':
      return body.constructors
        .map((c) => {
          if (!c.arg) return c.name;
          const arg = typeToString(c.arg);
          return `${c.name} of ${c.arg.kind === 'tarrow' ? `(${arg})` : arg}`;
        })
        .join(' | ');
    case 'record':
      return `{ ${body.fields.map((f) => `${f.mutable ? 'mutable ' : ''}${f.name} : ${typeToString(f.type)}`).join('; ')} }`;
    case 'alias':
      return typeToString(body.type);
    case 'abstract':
      return '';
  }
}

/** `'a tree`, `('a, 'b) result`, `shape`. */
export function typeDefHead(def: TypeDef): string {
  if (def.params.length === 0) return def.name;
  if (def.params.length === 1) return `${def.params[0]} ${def.name}`;
  return `(${def.params.join(', ')}) ${def.name}`;
}

export function typeDefToString(def: TypeDef): string {
  const body = typeDefBodyToString(def.body);
  return body ? `type ${typeDefHead(def)} = ${body}` : `type ${typeDefHead(def)}`;
}
