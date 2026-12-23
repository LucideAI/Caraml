import type { MemoryBlock, MemoryFrame, MemorySlot, MemoryState, MemoryVariable } from '../types';
import type { Slot, Value } from './types';
import { UNNAMED_ARGUMENT, locationAt } from './bytecode';
import { displayValue } from './display';
import { displayFloat, escapeString, typeDefBodyToString, typeDefHead } from './format';
import type { Frame, Machine } from './vm';

// ══════════════════════════════════════════════════════════════════════════════
// Describes the memory of a machine as a graph: variables and the blocks they
// reach. Blocks nobody points to any more are absent, as after a garbage
// collection. The layout follows OCaml's: `Node (l, v, r)` is one block of
// three fields, constant constructors and integers are immediate.
// ══════════════════════════════════════════════════════════════════════════════

const MAX_BLOCKS = 150;
const MAX_FIELDS = 24;
const MAX_FRAMES = 12;
const MAX_TEXT = 28;

const shorten = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

/** Gives blocks a number that stays the same from one snapshot to the next. */
export class BlockIds {
  private readonly ids = new WeakMap<object, number>();
  private next = 1;

  of(block: Value): number {
    let id = this.ids.get(block);
    if (id === undefined) {
      id = this.next++;
      this.ids.set(block, id);
    }
    return id;
  }
}

const contentsOf = (slot: Slot): Value | undefined => (slot.tag === 'cell' ? slot.value : slot);

/** The text of a value held directly in a variable or field, or null for a pointer to a block. */
function immediate(value: Value): string | null {
  switch (value.tag) {
    case 'int': return String(value.value);
    case 'float': return displayFloat(value.value);
    case 'string': return `"${shorten(escapeString(value.value))}"`;
    case 'char': return `'${escapeString(value.value, "'")}'`;
    case 'bool': return String(value.value);
    case 'unit': return '()';
    case 'nil': return '[]';
    case 'builtin': return value.label.includes('.') ? value.label : 'fun';
    case 'fun': return value.captured.length + value.args.length === 0 ? 'fun' : null;
    case 'constructor': return value.value === undefined ? value.name : null;
    default: return null;
  }
}

export function takeSnapshot(machine: Machine, ids = new BlockIds()): MemoryState {
  const blocks: MemoryBlock[] = [];
  const seen = new Set<Value>();
  const queue: Value[] = [];
  let truncated = false;

  const slot = (value: Value): MemorySlot => {
    const text = immediate(value);
    if (text !== null) return { text };
    if (!seen.has(value)) {
      if (seen.size >= MAX_BLOCKS) {
        truncated = true;
        return { text: '…' };
      }
      seen.add(value);
      queue.push(value);
    }
    return { text: '', target: ids.of(value) };
  };

  const describe = (value: Value): MemoryBlock => {
    const id = ids.of(value);
    const block = (kind: MemoryBlock['kind'], label: string, fields: [string | undefined, Value][]): MemoryBlock => {
      const omitted = fields.length - MAX_FIELDS;
      return {
        id, kind, label,
        fields: fields.slice(0, MAX_FIELDS).map(([name, field]) => ({ name, slot: slot(field) })),
        ...(omitted > 0 ? { omitted } : {}),
      };
    };
    const unnamed = (values: Value[]): [undefined, Value][] => values.map((v) => [undefined, v]);
    switch (value.tag) {
      case 'cons': return block('cons', '::', unnamed([value.head, value.tail]));
      case 'tuple': return block('tuple', '', unnamed(value.elements));
      case 'record': return block('record', '', [...value.fields]);
      case 'ref': return block('ref', 'ref', unnamed([value.value]));
      case 'array': return block('array', '', value.elements.map((v, i) => [String(i), v]));
      case 'hashtbl':
        return block('hashtbl', 'Hashtbl', [...value.table.values()].flatMap(({ key, values }) =>
          values.map((v): [string, Value] => [shorten(displayValue(key)), v]).reverse()));
      case 'constructor': {
        const argument = value.value!;
        const several = argument.tag === 'tuple' && machine.hasSeveralArguments(value.name);
        return block('constructor', value.name, unnamed(several ? argument.elements : [argument]));
      }
      case 'fun': {
        const captured = value.code.captures.flatMap((capture, i): [string, Value][] => {
          const content = contentsOf(value.captured[i]);
          return content ? [[capture.name, content]] : [];
        });
        const received = value.args.map((v): [undefined, Value] => [undefined, v]);
        return block('closure', value.code.name === 'fun' ? 'fun' : `fun ${value.code.name}`, [...captured, ...received]);
      }
      default: return block('tuple', value.tag, []);
    }
  };

  const globals = machine.visibleGlobals();
  const frames: MemoryFrame[] = [{
    name: 'Global',
    // Plain top-level functions are code, not data: they would only add noise.
    variables: globals
      .filter(({ value }) => immediate(value) === null || (value.tag !== 'fun' && value.tag !== 'builtin'))
      .map(({ name, value, type }) => ({ name, type, slot: slot(value) })),
  }];

  // After an error, the frames are the ones that were active when it occurred.
  const active = machine.frames;
  const first = Math.max(0, active.length - MAX_FRAMES);
  for (let i = first; i < active.length; i++) {
    const frame = active[i];
    const isLast = i === active.length - 1;
    const variables = localVariables(machine, frame, i, slot);
    if (isLast && machine.currentStep?.kind === 'return') {
      const result = contentsOf(machine.stack[machine.sp - 1]);
      if (result) variables.push({ name: '‹result›', type: machine.inferType(result), slot: slot(result) });
    }
    if (i === 0 && variables.length === 0) continue; // a top-level item on its own
    const loc = (isLast && machine.currentStep?.loc) || (frame.native ? undefined : locationAt(frame.code, frame.pc));
    frames.push({ name: frame.code.name, line: loc?.line, variables });
  }

  // Breadth first, so that a limited view shows the top of every structure.
  for (let i = 0; i < queue.length; i++) blocks.push(describe(queue[i]));

  return {
    frames,
    omittedFrames: first,
    blocks,
    truncated,
    environment: globals.map(({ name, value, type }) => ({ name, type, value: displayValue(value) })),
    typeDefinitions: machine.declaredTypes.map((def) => ({
      name: typeDefHead(def),
      definition: typeDefBodyToString(def.body),
    })),
  };
}

function localVariables(
  machine: Machine, frame: Frame, index: number, slot: (value: Value) => MemorySlot,
): MemoryVariable[] {
  const visible = new Map<string, MemoryVariable>();
  // Slots above this one belong to the next frame.
  const limit = machine.frames[index + 1]?.base ?? machine.sp;
  for (const v of frame.code.variables) {
    if (frame.pc < v.start || frame.pc > v.end || frame.base + v.slot >= limit) continue;
    const value = contentsOf(machine.stack[frame.base + v.slot]);
    if (!value) continue;
    visible.delete(v.name); // an inner definition hides an outer one
    visible.set(v.name, { name: v.name, type: machine.inferType(value), slot: slot(value) });
  }
  // The argument of `function` matters until its parts have names.
  const unnamed = visible.get(UNNAMED_ARGUMENT);
  if (unnamed && visible.size > 1) visible.delete(UNNAMED_ARGUMENT);
  else if (unnamed) unnamed.name = '‹arg›';
  return [...visible.values()];
}

/**
 * What changed between two snapshots of the same run: `block:ID` for a new
 * block, `block:ID:FIELD` for a modified field, `frame:DEPTH:NAME` for a new or
 * modified variable.
 */
export function changesBetween(before: MemoryState, after: MemoryState): string[] {
  const changes: string[] = [];
  const same = (a: MemorySlot | undefined, b: MemorySlot) => a !== undefined && a.text === b.text && a.target === b.target;
  const previousBlocks = new Map(before.blocks.map((b) => [b.id, b]));
  for (const block of after.blocks) {
    const previous = previousBlocks.get(block.id);
    if (!previous) {
      changes.push(`block:${block.id}`);
      continue;
    }
    block.fields.forEach((field, i) => {
      if (!same(previous.fields[i]?.slot, field.slot)) changes.push(`block:${block.id}:${i}`);
    });
  }
  after.frames.forEach((frame, depth) => {
    const previous = before.frames[depth];
    const known = previous?.name === frame.name ? new Map(previous.variables.map((v) => [v.name, v.slot])) : null;
    for (const v of frame.variables) {
      if (!same(known?.get(v.name), v.slot)) changes.push(`frame:${depth}:${v.name}`);
    }
  });
  return changes;
}
