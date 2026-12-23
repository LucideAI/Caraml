import { describe, expect, it, vi } from 'vitest';
import type { DebugState } from '../types';
import { debug, Debugger } from './index';
import { Session } from './session';
import type { Response } from './session';

// Some programs are long to run on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

function start(source: string): Debugger {
  const result = debug(source);
  if (!(result instanceof Debugger)) throw new Error(result.message);
  return result;
}

/** Every state of a run, from the first step to the end. */
function walk(d: Debugger): DebugState[] {
  const states = [d.move({ to: 0 })];
  while (states[states.length - 1].index < states[0].total) states.push(d.move({ to: states.length }));
  return states;
}

const textAt = (source: string, state: DebugState) => {
  const { step } = state;
  if (!step) return null;
  const lines = source.split('\n').slice(step.line - 1, step.endLine);
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, step.endColumn - 1);
  lines[0] = lines[0].slice(step.column - 1);
  return lines.join('\n');
};

const FACTORIAL = `let rec fact n =
  if n = 0 then 1
  else n * fact (n - 1)
let r = fact 2`;

describe('step-by-step execution', () => {
  it('goes through calls, expressions and returns', () => {
    const steps = walk(start(FACTORIAL)).map((s) => [s.step?.kind, s.step?.description ?? textAt(FACTORIAL, s)]);
    expect(steps).toEqual([
      ['expression', 'fact'],
      ['expression', 'r = fact 2'],
      ['call', 'fact 2'],
      ['expression', 'n * fact (n - 1)'],
      ['call', 'fact 1'],
      ['expression', 'n * fact (n - 1)'],
      ['call', 'fact 0'],
      ['expression', '1'],
      ['return', 'fact returns 1'],
      ['return', 'fact returns 1'],
      ['return', 'fact returns 2'],
      [undefined, null],
    ]);
  });

  it('shows the same states backwards as forwards', () => {
    const d = start(`
let l = ref [1]
let t = Hashtbl.create 1
let push x = l := x :: !l; Hashtbl.add t x (Random.int 1000); print_int (List.length !l)
let () = List.iter push [2; 3]
let now = Sys.time ()`);
    const forwards = walk(d);
    expect(forwards.length).toBeGreaterThan(10);
    const comparable = (s: DebugState) => ({ ...s, changes: [], memory: { ...s.memory, blocks: s.memory.blocks.map((b) => ({
      kind: b.kind, values: b.fields.map((f) => f.slot.target === undefined ? f.slot.text : 'pointer') })), frames: s.memory.frames.map((f) => f.name) } });
    for (let i = forwards.length - 2; i >= 0; i--) expect(comparable(d.move({ to: i }))).toEqual(comparable(forwards[i]));
  });

  it('steps over calls and out of functions', () => {
    const d = start(FACTORIAL);
    d.move({ to: 3 });
    const over = d.move({ over: true });
    expect(over.step?.description).toBe('fact returns 2');
    d.move({ to: 7 });
    expect(d.move({ out: true }).step?.description).toBe('fact returns 1');
    expect(d.state().depth).toBe(3);
  });

  it('tells which blocks are new and which slots changed', () => {
    const d = start('let c = ref 1\nlet l = [1; 2]\nlet () = c := 5; print_int !c');
    const states = walk(d);
    const cons = states.find((s) => s.memory.blocks.some((b) => b.kind === 'cons'))!;
    expect(cons.changes).toContain('frame:0:l');
    expect(cons.changes.filter((c) => /^block:\d+$/.test(c))).toHaveLength(2);
    const ref = cons.memory.blocks.find((b) => b.kind === 'ref')!;
    const changed = states.find((s) => s.changes.includes(`block:${ref.id}:0`))!;
    expect(changed.memory.blocks.find((b) => b.id === ref.id)!.fields[0].slot.text).toBe('5');
  });

  it('describes shared and nested values as blocks', () => {
    const { memory } = walk(start(`
type 'a tree = Empty | Node of 'a * 'a tree * 'a tree
let leaf = Node (1, Empty, Empty)
let t = Node (2, leaf, leaf)`)).pop()!;
    const [leaf, tree] = ['leaf', 't'].map((name) => {
      const { target } = memory.frames[0].variables.find((v) => v.name === name)!.slot;
      return memory.blocks.find((b) => b.id === target)!;
    });
    expect(memory.blocks).toHaveLength(2);
    expect(tree).toMatchObject({ kind: 'constructor', label: 'Node' });
    expect(tree.fields.map((f) => f.slot)).toEqual([{ text: '2' }, { text: '', target: leaf.id }, { text: '', target: leaf.id }]);
  });

  it('shows the value a function returns, and what it shares', () => {
    const state = walk(start('let push x l = x :: l\nlet a = [1]\nlet b = push 0 a')).find((s) => s.step?.kind === 'return')!;
    const variable = (frame: number, name: string) => state.memory.frames[frame].variables.find((v) => v.name === name)!.slot.target;
    const result = state.memory.blocks.find((b) => b.id === variable(1, '‹result›'))!;
    expect(result.fields[1].slot.target).toBe(variable(0, 'a'));
  });

  it('ends on the error of the program', () => {
    const last = walk(start('let f x = 1 / x\nlet r = f 0')).pop()!;
    expect(last).toMatchObject({ step: null, error: { line: 1, message: 'Exception: Division_by_zero' } });
    const illTyped = walk(start('let a = 1\nlet b = a + "x"')).pop()!;
    expect(illTyped.error?.line).toBe(2);
  });

  it('limits the steps of an endless program', () => {
    const d = start('let rec f n = f (n + 1)\nlet r = f 0');
    const last = d.move({ to: 1e9 });
    expect(last).toMatchObject({ truncated: true, index: last.total });
    expect(last.step).not.toBeNull();
    expect(d.move({ to: last.index + 1 }).index).toBe(last.total);
    expect(d.move({ to: 5 }).index).toBe(5);
  });

  it('refuses a program with a syntax error', () => {
    expect(debug('let = 1')).not.toBeInstanceOf(Debugger);
  });
});

describe('worker session', () => {
  it('sends output while running and stops on request', async () => {
    const responses: Response[] = [];
    const session = new Session((response) => responses.push(response));
    const running = session.handle({
      type: 'run', id: 1, source: 'let n = ref 0\nlet () = while true do incr n; if !n mod 10000 = 0 then print_char \'.\' done',
    });
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    await session.handle({ type: 'stop' });
    await running;
    expect(responses.some((r) => r.type === 'output' && r.output.startsWith('.'))).toBe(true);
    const last = responses[responses.length - 1];
    if (last.type !== 'result') throw new Error('no result');
    expect(last.result.errors[0].message).toBe('Interrupted');
    expect(last.result.output).toMatch(/^\.+$/);
    expect(last.result.memoryState.environment.map((v) => v.name)).toEqual(['n']);
  });

  it('answers debugging requests', async () => {
    const responses: Response[] = [];
    const session = new Session((response) => responses.push(response));
    await session.handle({ type: 'debug', id: 1, source: 'let x = 1' });
    await session.handle({ type: 'move', id: 2, move: { to: 1 } });
    await session.handle({ type: 'debug', id: 3, source: 'let' });
    expect(responses.map((r) => [r.type, r.id])).toEqual([['state', 1], ['state', 2], ['rejected', 3]]);
    // Everything sent must survive the copy to the page.
    expect(structuredClone(responses)).toEqual(responses);
  });
});
