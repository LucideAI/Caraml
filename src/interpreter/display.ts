import { displayFloat, escapeString } from './format';
import type { Value } from './types';

const MAX_DEPTH = 20;
const MAX_ITEMS = 300;

/** True when `text` needs parentheses as a constructor argument: `Some (-1)`. */
function needsParens(val: Value): boolean {
  return (val.tag === 'constructor' && val.value !== undefined)
    || ((val.tag === 'int' || val.tag === 'float') && (val.value < 0 || Object.is(val.value, -0)));
}

function joinItems(items: Value[], depth: number): string {
  const shown = items.slice(0, MAX_ITEMS).map((e) => displayValue(e, depth + 1));
  if (items.length > MAX_ITEMS) shown.push('...');
  return shown.join('; ');
}

/**
 * Formats a runtime value the way the OCaml toplevel prints it.
 * Standalone so it can be used without an Evaluator instance.
 */
export function displayValue(val: Value, depth: number = 0): string {
  if (depth > MAX_DEPTH) return '...';
  switch (val.tag) {
    case 'int': return val.value.toString();
    case 'float': return displayFloat(val.value);
    case 'string': return `"${escapeString(val.value)}"`;
    case 'char': return `'${escapeString(val.value, "'")}'`;
    case 'bool': return val.value ? 'true' : 'false';
    case 'unit': return '()';
    case 'nil': return '[]';
    case 'cons': {
      const items: Value[] = [];
      let cell: Value = val;
      while (cell.tag === 'cons' && items.length <= MAX_ITEMS) {
        items.push(cell.head);
        cell = cell.tail;
      }
      return `[${joinItems(items, depth)}]`;
    }
    case 'tuple':
      return `(${val.elements.map((e) => displayValue(e, depth + 1)).join(', ')})`;
    case 'fun': return '<fun>';
    case 'builtin': return '<fun>';
    case 'ref': return `{contents = ${displayValue(val.value, depth + 1)}}`;
    case 'constructor': {
      if (val.value === undefined) return val.name;
      const arg = displayValue(val.value, depth + 1);
      return `${val.name} ${needsParens(val.value) ? `(${arg})` : arg}`;
    }
    case 'record': {
      const fields = Array.from(val.fields.entries()).map(([k, v]) => `${k} = ${displayValue(v, depth + 1)}`);
      return `{${fields.join('; ')}}`;
    }
    case 'array':
      return `[|${joinItems(val.elements, depth)}|]`;
    case 'hashtbl': return '<abstr>';
    default: return '<unknown>';
  }
}
