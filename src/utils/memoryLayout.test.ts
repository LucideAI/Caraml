import { describe, expect, it } from 'vitest';
import { interpret } from '../interpreter';
import { layoutMemory } from './memoryLayout';
import type { PlacedBlock } from './memoryLayout';

const layoutOf = (source: string) => {
  const result = interpret(source);
  expect(result.errors).toEqual([]);
  return layoutMemory(result.memoryState);
};

const overlap = (a: PlacedBlock, b: PlacedBlock) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('memory graph layout', () => {
  it('lays a list out as a horizontal chain', () => {
    const { blocks, edges } = layoutOf('let l = [1; 2; 3]');
    expect(new Set(blocks.map((b) => b.y)).size).toBe(1);
    expect(blocks.map((b) => b.x)).toEqual([...blocks.map((b) => b.x)].sort((a, b) => a - b));
    expect(edges).toHaveLength(3);
  });

  it('puts the subtrees of a node under it, side by side', () => {
    const { blocks } = layoutOf('type t = E | N of t * int * t\nlet t = N (N (E, 1, E), 2, N (E, 3, E))');
    const [root, left, right] = blocks;
    expect(left.y).toBeGreaterThan(root.y + root.height);
    expect(right.y).toBe(left.y);
    expect(root.x + root.width / 2).toBeCloseTo((left.x + right.x + right.width) / 2);
  });

  it('never overlaps blocks, and keeps them inside the drawing', () => {
    const { blocks, frames, width, height } = layoutOf(`
      type t = E | N of t * int * t
      let rec insert x = function E -> N (E, x, E) | N (l, v, r) -> if x < v then N (insert x l, v, r) else N (l, v, insert x r)
      let tree = List.fold_left (fun t x -> insert x t) E [5; 2; 8; 1; 3; 9; 7]
      let nested = [[1; 2]; []; [3]]
      let pairs = [("a", ref 1); ("b", ref 2)]
      let shared = List.tl nested
      let boxed = ref tree
      let m = Array.make_matrix 2 3 0
      let counter = let n = ref 0 in fun () -> incr n; !n`);
    expect(blocks.length).toBeGreaterThan(20);
    blocks.forEach((a, i) => blocks.slice(i + 1).forEach((b) => expect(overlap(a, b), `${a.id} and ${b.id}`).toBe(false)));
    for (const b of blocks) {
      expect(b.x).toBeGreaterThan(frames[0].x + frames[0].width);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      expect(b.y + b.height).toBeLessThanOrEqual(height);
    }
  });

  it('draws a shared or cyclic structure once', () => {
    const { blocks, edges } = layoutOf(`
      type node = { mutable next : node option; id : int }
      let a = { next = None; id = 1 }
      let () = a.next <- Some a
      let b = a`);
    expect(blocks).toHaveLength(2);
    expect(edges).toHaveLength(4);
  });
});
