import { Play, Square } from 'lucide-react';
import { useStore } from '../store';

/** Runs the program, or stops it while it is running. */
export function RunButton({ onRun, onStop }: { onRun?: () => void; onStop?: () => void }) {
  const isRunning = useStore((s) => s.isRunning);
  if (isRunning) {
    return (
      <button onClick={onStop} className="btn-danger btn-sm gap-1.5" title="Stop the program">
        <Square size={12} fill="currentColor" />
        <span className="hidden sm:inline">Stop</span>
      </button>
    );
  }
  return (
    <button onClick={onRun} className="btn-primary btn-sm gap-1.5" title="Run (Ctrl+Enter)">
      <Play size={14} />
      <span className="hidden sm:inline">Run</span>
    </button>
  );
}
