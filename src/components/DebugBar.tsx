import { useEffect, useState } from 'react';
import {
  ArrowUpFromLine, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Pause, Play, Redo2, X,
} from 'lucide-react';
import { useStore } from '../store';

const PLAY_INTERVAL_MS = 450;

/** Controls of the step-by-step execution, shown above the editor. */
export function DebugBar() {
  const debugState = useStore((s) => s.debugState);
  const moveDebug = useStore((s) => s.moveDebug);
  const stepDebug = useStore((s) => s.stepDebug);
  const stopDebug = useStore((s) => s.stopDebug);
  const [playing, setPlaying] = useState(false);

  const index = debugState?.index ?? 0;
  const total = debugState?.total ?? 0;
  const atEnd = index >= total;

  useEffect(() => {
    if (!playing) return;
    if (atEnd) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => { void moveDebug({ to: index + 1 }); }, PLAY_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [playing, atEnd, index, moveDebug]);

  if (!debugState) return null;
  const { step, error, truncated } = debugState;

  const stepBy = (delta: number) => {
    setPlaying(false);
    stepDebug(delta);
  };
  const go = (to: number) => {
    setPlaying(false);
    void moveDebug({ to });
  };

  return (
    <div className="shrink-0 border-b border-ide-border bg-ide-panel px-3 py-1.5" data-testid="debug-bar">
      <div className="flex items-center gap-1">
        <Control title="First step" onClick={() => go(0)} disabled={index === 0}><ChevronsLeft size={16} /></Control>
        <Control title="Previous step (Shift+F10)" onClick={() => stepBy(-1)} disabled={index === 0}><ChevronLeft size={16} /></Control>
        <Control title={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)} disabled={atEnd && !playing}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </Control>
        <Control title="Next step (F10)" onClick={() => stepBy(1)} disabled={atEnd}><ChevronRight size={16} /></Control>
        <Control title="Last step" onClick={() => go(total)} disabled={atEnd}><ChevronsRight size={16} /></Control>
        <div className="w-px h-4 bg-ide-border mx-1" />
        <Control title="Step over calls" onClick={() => { setPlaying(false); void moveDebug({ over: true }); }} disabled={atEnd}>
          <Redo2 size={15} />
        </Control>
        <Control title="Run until this function returns" onClick={() => { setPlaying(false); void moveDebug({ out: true }); }} disabled={atEnd || debugState.depth < 2}>
          <ArrowUpFromLine size={15} />
        </Control>
        <input
          type="range"
          min={0}
          max={total}
          value={index}
          onChange={(e) => go(Number(e.target.value))}
          className="flex-1 mx-2 min-w-[60px] accent-amber-400 cursor-pointer"
          aria-label="Position in the execution"
        />
        <span
          className="text-[11px] font-mono text-t-muted tabular-nums whitespace-nowrap"
          title={truncated ? 'The program continues after the last step shown' : undefined}
        >
          {index} / {total}{truncated && '+'}
        </span>
        <Control title="Leave step-by-step mode" onClick={stopDebug}><X size={15} /></Control>
      </div>
      <div className="h-5 flex items-center text-[11px] font-mono truncate" aria-live="polite">
        {step ? (
          <>
            <span className={`mr-2 shrink-0 ${step.kind === 'return' ? 'text-emerald-400' : 'text-amber-400'}`}>
              {step.kind === 'call' ? 'call' : step.kind === 'return' ? 'return' : 'next'}
            </span>
            <span className="text-t-secondary truncate">{step.description ?? `line ${step.line}`}</span>
          </>
        ) : error ? (
          <span className="text-rose-400 truncate">{error.message}</span>
        ) : (
          <span className="text-emerald-400">Program finished</span>
        )}
      </div>
    </div>
  );
}

function Control({ title, onClick, disabled, children }: {
  title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode;
}) {
  return (
    <button onClick={onClick} disabled={disabled} title={title} aria-label={title} className="btn-icon p-1 disabled:opacity-30 disabled:pointer-events-none">
      {children}
    </button>
  );
}
