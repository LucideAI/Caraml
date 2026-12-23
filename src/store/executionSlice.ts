import type { StateCreator } from 'zustand';
import type { DebugMove, DebugState, ExecutionResult, MemoryState } from '../types';
import { moveDebugger, startDebugging } from '../services/interpreter';
import { EMPTY_MEMORY } from '../interpreter';
import type { AppState } from './types';

export interface ExecutionSlice {
  executionResult: ExecutionResult | null;
  isRunning: boolean;
  /** What the running program has printed so far. */
  liveOutput: string;
  memoryState: MemoryState | null;
  /** The step-by-step execution in progress, and the file it runs. */
  debugState: DebugState | null;
  debugFile: string;
  setExecutionResult: (result: ExecutionResult | null) => void;
  setIsRunning: (running: boolean) => void;
  setLiveOutput: (output: string) => void;
  startDebug: (source: string) => Promise<void>;
  moveDebug: (move: DebugMove) => Promise<void>;
  /** Moves by a number of steps, counted from where the moves in progress lead. */
  stepDebug: (delta: number) => void;
  stopDebug: () => void;
}

/** Identifies the current session, to ignore answers about a previous one. */
let debugSession = 0;
/** Moves are sent one at a time: dragging the slider only keeps the last position. */
let moving = false;
let nextMove: DebugMove | null = null;
/** Where the move in progress leads, when it is known. */
let target: number | null = null;

export const createExecutionSlice: StateCreator<AppState, [], [], ExecutionSlice> = (set, get) => ({
  executionResult: null,
  isRunning: false,
  liveOutput: '',
  memoryState: null,
  debugState: null,
  debugFile: '',
  setExecutionResult: (result) => set({ executionResult: result, memoryState: result?.memoryState || null }),
  setIsRunning: (running) => set({ isRunning: running, liveOutput: '' }),
  setLiveOutput: (output) => set({ liveOutput: output }),

  startDebug: async (source) => {
    const session = ++debugSession;
    nextMove = null;
    const file = get().activeFile;
    const answer = await startDebugging(source, get().maxRecursionDepth);
    if (session !== debugSession) return;
    if ('rejected' in answer) {
      get().setExecutionResult({
        output: '', values: [], errors: [answer.rejected], executionTimeMs: 0, source: 'browser',
        memoryState: EMPTY_MEMORY,
      });
      return;
    }
    const { state } = answer;
    set({ debugState: state, debugFile: file, executionResult: null, memoryState: state.memory, showMemoryPanel: true });
  },

  moveDebug: async (move) => {
    nextMove = move;
    if (moving) return;
    moving = true;
    const session = debugSession;
    try {
      while (nextMove && session === debugSession) {
        const current: DebugMove = nextMove;
        nextMove = null;
        target = 'to' in current ? current.to : null;
        const answer = await moveDebugger(current);
        if (session !== debugSession) return;
        if ('rejected' in answer) {
          get().stopDebug();
          get().addNotification('error', answer.rejected.message);
          return;
        }
        set({ debugState: answer.state, memoryState: answer.state.memory });
      }
    } finally {
      moving = false;
      target = null;
    }
  },

  stepDebug: (delta) => {
    const { debugState, moveDebug } = get();
    if (!debugState) return;
    const from = nextMove && 'to' in nextMove ? nextMove.to : target ?? debugState.index;
    void moveDebug({ to: Math.max(0, Math.min(debugState.total, from + delta)) });
  },

  stopDebug: () => {
    if (!get().debugState) return;
    debugSession++;
    set({ debugState: null, debugFile: '' });
  },
});
