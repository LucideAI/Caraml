import { useCallback, useRef, useEffect } from 'react';
import { useStore } from '../store';
import { api } from '../services/api';
import { runInWorker, stopRun } from '../services/interpreter';
import { isAbortError } from '../utils/errors';

/**
 * Shared hook that encapsulates the run-code logic used by IDEPage,
 * LearnOcamlExercisePage and SharedPage.
 *
 * @param getCode  – callback that returns the source code to execute
 *                   (called at run-time so it always reads the latest value)
 */
export function useCodeRunner(getCode: () => string | null) {
  const { setExecutionResult, setIsRunning, setLiveOutput, startDebug, stopDebug } = useStore();

  const runAbortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);

  const cancel = useCallback(() => {
    runSeqRef.current += 1;
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    stopRun();
  }, []);

  // Cleanup on unmount
  useEffect(() => () => {
    cancel();
    stopDebug();
    setIsRunning(false);
  }, [cancel, stopDebug, setIsRunning]);

  const handleRun = useCallback(async () => {
    const code = getCode();
    if (!code) return;

    cancel();
    stopDebug();
    const runSeq = runSeqRef.current;
    const isCurrent = () => runSeqRef.current === runSeq;
    setIsRunning(true);

    const { capabilities, maxRecursionDepth } = useStore.getState();

    if (capabilities.ocaml) {
      const controller = new AbortController();
      runAbortRef.current = controller;
      try {
        const toplevelResult = await api.runToplevel(code, controller.signal);
        if (!isCurrent()) return;
        if (toplevelResult.backend) {
          // The browser interpreter also runs, for the memory view.
          const { memoryState } = await runInWorker(code, { maxRecursionDepth });
          if (!isCurrent()) return;
          setExecutionResult({
            output: toplevelResult.output || '',
            values: toplevelResult.values || [],
            errors: toplevelResult.errors || [],
            memoryState,
            executionTimeMs: toplevelResult.executionTimeMs || 0,
            source: 'server',
          });
          setIsRunning(false);
          return;
        }
      } catch (err: unknown) {
        if (isAbortError(err)) return;
      }
      if (!isCurrent()) return;
      runAbortRef.current = null;
    }

    const result = await runInWorker(code, {
      maxRecursionDepth,
      onOutput: (output) => { if (isCurrent()) setLiveOutput(output); },
    });
    if (!isCurrent()) return;
    setExecutionResult({ ...result, source: 'browser' });
    setIsRunning(false);
  }, [getCode, cancel, stopDebug, setExecutionResult, setIsRunning, setLiveOutput]);

  /** Stops the program; what it printed and computed so far is shown. */
  const handleStop = useCallback(() => {
    if (runAbortRef.current) {
      cancel();
      setIsRunning(false);
    } else {
      stopRun();
    }
  }, [cancel, setIsRunning]);

  /** Starts running the program step by step. */
  const handleDebug = useCallback(() => {
    const code = getCode();
    if (!code) return;
    cancel();
    setIsRunning(false);
    void startDebug(code);
  }, [getCode, cancel, setIsRunning, startDebug]);

  return { handleRun, handleStop, handleDebug };
}
