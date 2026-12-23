import type { MemoryBlock, MemoryBlockKind, MemorySlot, MemoryState } from '../types';

// ══════════════════════════════════════════════════════════════════════════════
// Places the memory graph in the plane: the frames and their variables on the
// left, the blocks they point to on the right. Lists run horizontally, the
// arguments of other values are placed under them, so a list looks like a chain
// and a tree looks like a tree.
// ══════════════════════════════════════════════════════════════════════════════

export interface PlacedField { x: number; width: number; name?: string; slot: MemorySlot }

export interface PlacedBlock {
  id: number;
  kind: MemoryBlockKind;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fields: PlacedField[];
  omitted?: number;
}

export interface PlacedVariable { name: string; type: string; slot: MemorySlot; y: number }

export interface PlacedFrame {
  /** Position in `MemoryState.frames`. */
  depth: number;
  name: string;
  line?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  variables: PlacedVariable[];
}

export interface Edge { key: string; path: string; /** Identifies the slot it leaves, as in `DebugState.changes`. */ source: string }

export interface MemoryLayout {
  width: number;
  height: number;
  frames: PlacedFrame[];
  blocks: PlacedBlock[];
  edges: Edge[];
}

export const CHAR_WIDTH = 6.7;
export const LABEL_HEIGHT = 15;
export const FIELD_HEIGHT = 24;
export const NAMED_FIELD_HEIGHT = 34;
export const VARIABLE_HEIGHT = 22;
export const FRAME_HEADER_HEIGHT = 22;
const FIELD_PADDING = 8;
const MIN_FIELD_WIDTH = 24;
const CELL_GAP = 22;
const SIBLING_GAP = 14;
const LEVEL_GAP = 26;
const STRUCTURE_GAP = 16;
const FRAME_GAP = 12;
const COLUMN_GAP = 40;
const MARGIN = 10;
const RETURN_MARGIN = 44;
const MAX_VARIABLE_TEXT = 24;

const textWidth = (text: string) => text.length * CHAR_WIDTH;

/** The size of a block, and its fields relative to its left edge. */
function measure(block: MemoryBlock): PlacedBlock {
  const named = block.fields.some((f) => f.name !== undefined);
  let x = 0;
  const fields = block.fields.map((field): PlacedField => {
    const content = Math.max(textWidth(field.slot.text), textWidth(field.name ?? '') * 0.85);
    const width = Math.max(MIN_FIELD_WIDTH, content + 2 * FIELD_PADDING);
    const placed = { x, width, name: field.name, slot: field.slot };
    x += width;
    return placed;
  });
  if (block.omitted) x += 34;
  const label = labelOf(block);
  const width = Math.max(x, label ? textWidth(label) * 0.9 + 6 : 0, MIN_FIELD_WIDTH);
  // Widen the last field rather than leave a hole when the label is the longest.
  if (width > x && fields.length > 0 && !block.omitted) fields[fields.length - 1].width += width - x;
  return {
    id: block.id, kind: block.kind, label, x: 0, y: 0, width,
    height: (label ? LABEL_HEIGHT : 0) + (named ? NAMED_FIELD_HEIGHT : FIELD_HEIGHT),
    fields, omitted: block.omitted,
  };
}

/** Cons cells are recognizable by their shape; their label would only repeat itself. */
const labelOf = (block: MemoryBlock) => (block.kind === 'cons' ? '' : block.label);

interface Structure { width: number; height: number; blocks: PlacedBlock[] }

const move = (structure: Structure, dx: number, dy: number) => {
  for (const block of structure.blocks) {
    block.x += dx;
    block.y += dy;
  }
};

export function layoutMemory(memory: MemoryState): MemoryLayout {
  const source = new Map(memory.blocks.map((b) => [b.id, b]));
  const placed = new Map<number, PlacedBlock>();

  /** A block is drawn where it is first reached; later pointers share it. */
  const isNew = (id: number | undefined): id is number => id !== undefined && source.has(id) && !placed.has(id);

  const place = (id: number): Structure => {
    const block = source.get(id)!;
    return block.kind === 'cons' ? placeList(id) : placeNode(block);
  };

  const placeList = (first: number): Structure => {
    // Reserve the whole spine before the elements, which may point into it.
    const cells: PlacedBlock[] = [];
    for (let id: number | undefined = first; isNew(id) && source.get(id)!.kind === 'cons';) {
      const cell = measure(source.get(id)!);
      placed.set(id, cell);
      cells.push(cell);
      id = cell.fields[1].slot.target;
    }
    const blocks: PlacedBlock[] = [];
    let x = 0;
    let height = 0;
    for (const cell of cells) {
      const head = cell.fields[0].slot.target;
      let column = cell.width;
      cell.x = x;
      blocks.push(cell);
      if (isNew(head)) {
        const element = place(head);
        move(element, x, cell.height + LEVEL_GAP);
        blocks.push(...element.blocks);
        column = Math.max(column, element.width);
        height = Math.max(height, cell.height + LEVEL_GAP + element.height);
      }
      height = Math.max(height, cell.height);
      x += column + CELL_GAP;
    }
    let width = x - CELL_GAP;
    // The tail of the last cell can only be a new block for an ill-formed list.
    const last = cells[cells.length - 1].fields[1].slot.target;
    if (isNew(last)) {
      const rest = place(last);
      move(rest, x, 0);
      blocks.push(...rest.blocks);
      width = x + rest.width;
      height = Math.max(height, rest.height);
    }
    return { width, height, blocks };
  };

  const placeNode = (block: MemoryBlock): Structure => {
    const node = measure(block);
    placed.set(block.id, node);
    const children: Structure[] = [];
    for (const field of node.fields) if (isNew(field.slot.target)) children.push(place(field.slot.target));
    if (children.length === 0) return { width: node.width, height: node.height, blocks: [node] };

    if (block.kind === 'ref') {
      const [child] = children;
      // Align the arrow with the first row of what the reference contains.
      const root = child.blocks[0];
      const offset = fieldCenter(node) - fieldCenter(root) - root.y;
      node.y = Math.max(0, -offset);
      move(child, node.width + CELL_GAP, Math.max(0, offset));
      return {
        width: node.width + CELL_GAP + child.width,
        height: Math.max(node.y + node.height, Math.max(0, offset) + child.height),
        blocks: [node, ...child.blocks],
      };
    }

    let x = 0;
    for (const child of children) {
      move(child, x, node.height + LEVEL_GAP);
      x += child.width + SIBLING_GAP;
    }
    const row = x - SIBLING_GAP;
    const center = (b: PlacedBlock) => b.x + b.width / 2;
    const roots = children.map((child) => child.blocks[0]);
    const wanted = (center(roots[0]) + center(roots[roots.length - 1])) / 2 - node.width / 2;
    const shift = Math.max(0, -wanted);
    for (const child of children) move(child, shift, 0);
    node.x = wanted + shift;
    return {
      width: Math.max(row + shift, node.x + node.width),
      height: node.height + LEVEL_GAP + Math.max(...children.map((c) => c.height)),
      blocks: [node, ...children.flatMap((c) => c.blocks)],
    };
  };

  // ── Frames ──────────────────────────────────────────────────────────────
  const shown = memory.frames
    .map((f, depth) => ({ ...f, depth }))
    .filter((f) => f.depth > 0 || f.variables.length > 0);
  const variableText = (v: { name: string; slot: MemorySlot }) =>
    v.name.length + 3 + (v.slot.target === undefined ? Math.min(v.slot.text.length, MAX_VARIABLE_TEXT + 6) : 2);
  const frameWidth = Math.max(
    96,
    ...shown.map((f) => textWidth(f.name + (f.line ? ` line ${f.line}` : '')) + 26),
    ...shown.flatMap((f) => f.variables.map((v) => variableText(v) * CHAR_WIDTH + 20)),
  );
  let y = MARGIN;
  const frames = shown.map((frame): PlacedFrame => {
    const height = FRAME_HEADER_HEIGHT + frame.variables.length * VARIABLE_HEIGHT + (frame.variables.length > 0 ? 6 : 0);
    const result: PlacedFrame = {
      depth: frame.depth, name: frame.name, line: frame.line, x: MARGIN, y, width: frameWidth, height,
      variables: frame.variables.map((v, i) => ({
        ...v, y: y + FRAME_HEADER_HEIGHT + i * VARIABLE_HEIGHT + VARIABLE_HEIGHT / 2,
      })),
    };
    y += height + FRAME_GAP;
    return result;
  });
  let bottom = y - FRAME_GAP;

  // ── Structures ──────────────────────────────────────────────────────────
  const left = MARGIN + frameWidth + COLUMN_GAP;
  let right = MARGIN + frameWidth;
  let nextY = MARGIN;
  for (const frame of frames) {
    for (const v of frame.variables) {
      if (!isNew(v.slot.target)) continue;
      const structure = place(v.slot.target);
      const root = structure.blocks[0];
      // Level with its variable when there is room, below the previous one otherwise.
      const top = Math.max(nextY, v.y - fieldCenter(root) - root.y);
      move(structure, left, top);
      nextY = top + structure.height + STRUCTURE_GAP;
      right = Math.max(right, left + structure.width);
      bottom = Math.max(bottom, top + structure.height);
    }
  }

  // ── Pointers ────────────────────────────────────────────────────────────
  const edges: Edge[] = [];
  const blocks = [...placed.values()];
  for (const frame of frames) {
    for (const v of frame.variables) {
      const target = v.slot.target !== undefined ? placed.get(v.slot.target) : undefined;
      if (!target) continue;
      const sourceKey = `frame:${frame.depth}:${v.name}`;
      edges.push({ key: sourceKey, source: sourceKey, path: fromFrame(frame.x + frame.width - 12, v.y, target, blocks) });
    }
  }
  for (const block of blocks) {
    block.fields.forEach((field, i) => {
      const target = field.slot.target !== undefined ? placed.get(field.slot.target) : undefined;
      if (!target) return;
      const key = `block:${block.id}:${i}`;
      const x = block.x + field.x + field.width / 2;
      const from = pointerY(block);
      const below = target.y > from + 8;
      const path = below ? downwards(x, from, target) : sideways(x, from, target);
      edges.push({ key, source: key, path });
    });
  }

  // Leave room for the arrows that go around by the right.
  const hasReturns = blocks.some((b) => b.fields.some((f) => {
    const target = f.slot.target !== undefined ? placed.get(f.slot.target) : undefined;
    return target !== undefined && target.y + target.height < b.y;
  }));

  return {
    width: Math.ceil(right + (hasReturns ? RETURN_MARGIN : MARGIN)), height: Math.ceil(bottom + MARGIN),
    frames, blocks, edges,
  };
}

/** Vertical position of the middle of the fields, relative to the top of the block. */
function fieldCenter(block: PlacedBlock): number {
  const top = block.label ? LABEL_HEIGHT : 0;
  return top + (block.height - top) / 2;
}

/** Vertical position of the dot a pointer leaves from. */
export function pointerY(block: PlacedBlock): number {
  const named = block.fields.some((f) => f.name !== undefined);
  return block.y + (named ? block.height - 12 : fieldCenter(block));
}

/** The arrow of a variable. It avoids running through the blocks on the left of its target. */
function fromFrame(x: number, y: number, target: PlacedBlock, blocks: PlacedBlock[]): string {
  const row = target.y + fieldCenter(target);
  const blocked = blocks.some((b) => b !== target && b.x < target.x && b.y - 4 < row && row < b.y + b.height + 4);
  if (!blocked) return sideways(x, y, target);
  const endX = target.x + target.width / 2;
  const fromBelow = y > target.y + target.height + 10;
  const endY = fromBelow ? target.y + target.height + 2 : target.y - 2;
  const approach = fromBelow ? endY + 28 : endY - 28;
  return `M ${r(x)} ${r(y)} C ${r(x + (endX - x) * 0.6)} ${r(y)}, ${r(endX)} ${r(approach)}, ${r(endX)} ${r(endY)}`;
}

/** An arrow entering `target` from the left, or from above when it is behind. */
function sideways(x: number, y: number, target: PlacedBlock): string {
  const endX = target.x - 2;
  const endY = target.y + fieldCenter(target);
  if (endX > x) {
    const bend = Math.max(10, (endX - x) / 2);
    return `M ${r(x)} ${r(y)} C ${r(x + bend)} ${r(y)}, ${r(endX - bend)} ${r(endY)}, ${r(endX)} ${r(endY)}`;
  }
  if (target.y + target.height < y - 8) {
    if (target.kind === 'cons') {
      // The right of a cell is taken by the arrow to the next one.
      const middle = target.x + target.width / 2;
      const bottom = target.y + target.height + 2;
      const bend = Math.max(12, (y - bottom) / 2);
      return `M ${r(x)} ${r(y)} C ${r(x)} ${r(y - bend)}, ${r(middle)} ${r(bottom + bend)}, ${r(middle)} ${r(bottom)}`;
    }
    // Up to a block drawn earlier: go around by the right.
    const side = target.x + target.width + 2;
    const bulge = Math.max(x, side) + 24 + (y - endY) * 0.12;
    return `M ${r(x)} ${r(y)} C ${r(bulge)} ${r(y)}, ${r(bulge)} ${r(endY)}, ${r(side)} ${r(endY)}`;
  }
  // Backwards on the same row: go around, above both ends.
  const top = Math.min(y, target.y) - 18;
  const middle = target.x + target.width / 2;
  return `M ${r(x)} ${r(y)} C ${r(x + 18)} ${r(top)}, ${r(middle)} ${r(top)}, ${r(middle)} ${r(target.y - 2)}`;
}

/** An arrow entering `target` from above. */
function downwards(x: number, y: number, target: PlacedBlock): string {
  const endX = target.x + target.width / 2;
  const endY = target.y - 2;
  const bend = Math.max(8, (endY - y) / 2);
  return `M ${r(x)} ${r(y)} C ${r(x)} ${r(y + bend)}, ${r(endX)} ${r(endY - bend)}, ${r(endX)} ${r(endY)}`;
}

const r = (n: number) => Math.round(n * 10) / 10;
