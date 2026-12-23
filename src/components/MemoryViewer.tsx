import { useState } from 'react';
import { BrainCircuit, ChevronDown, ChevronRight, Layers, Maximize2, Tag, Waypoints, X } from 'lucide-react';
import { useStore } from '../store';
import type { MemoryState } from '../types';
import { MemoryGraph } from './MemoryGraph';

const EMPTY_CHANGES: string[] = [];

export function MemoryViewer() {
  const memoryState = useStore((s) => s.memoryState);
  const changes = useStore((s) => s.debugState?.changes) ?? EMPTY_CHANGES;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);

  const section = (name: string) => ({
    expanded: !collapsed.has(name),
    onClick: () => {
      const next = new Set(collapsed);
      if (!next.delete(name)) next.add(name);
      setCollapsed(next);
    },
  });

  if (!memoryState) {
    return (
      <div className="flex flex-col h-full bg-ide-panel">
        <Title />
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="text-center text-t-ghost">
            <BrainCircuit size={32} className="mx-auto mb-2 opacity-50" />
            <p className="text-sm">Run code to see memory state</p>
          </div>
        </div>
      </div>
    );
  }

  const { environment, typeDefinitions, blocks, frames } = memoryState;
  const hasGraph = blocks.length > 0 || frames.length > 1;

  return (
    <div className="flex flex-col h-full bg-ide-panel">
      <Title>
        {hasGraph && (
          <button onClick={() => setExpanded(true)} className="btn-icon p-1" title="Enlarge the memory graph" aria-label="Enlarge the memory graph">
            <Maximize2 size={12} />
          </button>
        )}
      </Title>

      <div className="flex-1 overflow-auto p-2 text-xs font-mono">
        {hasGraph && (
          <>
            <SectionHeader icon={<Waypoints size={12} />} title="Stack and heap" count={blocks.length} {...section('graph')} />
            {!collapsed.has('graph') && (
              <div className="mb-3">
                <MemoryGraph memory={memoryState} changes={changes} />
                <GraphNotes memory={memoryState} />
              </div>
            )}
          </>
        )}

        <SectionHeader icon={<Layers size={12} />} title="Environment" count={environment.length} {...section('environment')} />
        {!collapsed.has('environment') && (
          <div className="mb-3 ml-1">
            {environment.length === 0 ? (
              <div className="text-t-ghost italic pl-4 py-1">No bindings</div>
            ) : (
              <div className="space-y-0.5">
                {environment.map((v) => (
                  <div key={v.name} className="flex items-start gap-1 pl-4 py-0.5 hover:bg-ide-hover rounded group">
                    <span className="text-violet-400 shrink-0">{v.name}</span>
                    <span className="text-t-ghost">:</span>
                    <span className="text-brand-400 shrink-0">{v.type}</span>
                    <span className="text-t-ghost">=</span>
                    <span className="text-emerald-400 whitespace-pre-wrap break-words min-w-0">{v.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {typeDefinitions.length > 0 && (
          <>
            <SectionHeader icon={<Tag size={12} />} title="Types" count={typeDefinitions.length} {...section('types')} />
            {!collapsed.has('types') && (
              <div className="mb-3 ml-1">
                {typeDefinitions.map((td) => (
                  <div key={td.name} className="pl-4 py-0.5 hover:bg-ide-hover rounded">
                    <span className="text-brand-400">type </span>
                    <span className="text-violet-400">{td.name}</span>
                    {td.definition && (
                      <>
                        <span className="text-t-ghost"> = </span>
                        <span className="text-t-muted whitespace-pre-wrap break-words">{td.definition}</span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {expanded && hasGraph && (
        <div className="modal-overlay p-6" onClick={() => setExpanded(false)}>
          <div className="modal-content w-full max-w-[1200px] !max-h-full" onClick={(e) => e.stopPropagation()}>
            <Title>
              <button onClick={() => setExpanded(false)} className="btn-icon p-1" title="Close" aria-label="Close"><X size={14} /></button>
            </Title>
            <div className="p-4 font-mono text-xs">
              <MemoryGraph memory={memoryState} changes={changes} maxScale={1.6} />
              <GraphNotes memory={memoryState} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Title({ children }: { children?: React.ReactNode }) {
  return (
    <div className="panel-header">
      <div className="flex items-center gap-2">
        <BrainCircuit size={12} />
        <span>Memory</span>
      </div>
      {children}
    </div>
  );
}

/** Says what a large graph leaves out. */
function GraphNotes({ memory }: { memory: MemoryState }) {
  const notes = [
    memory.omittedFrames > 0 && `${memory.omittedFrames.toLocaleString('en-US')} older calls not shown`,
    memory.truncated && 'More blocks are reachable than shown',
  ].filter(Boolean);
  return notes.length > 0 ? <p className="px-2 pt-1 text-[10px] text-t-faint">{notes.join(' · ')}</p> : null;
}

function SectionHeader({
  icon, title, count, expanded, onClick
}: {
  icon: React.ReactNode; title: string; count: number; expanded: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1.5 w-full px-2 py-1.5 text-xs font-semibold text-t-muted uppercase tracking-wider hover:bg-ide-hover rounded transition-colors"
    >
      {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      {icon}
      <span>{title}</span>
      <span className="ml-auto text-t-ghost text-[10px] font-normal">{count}</span>
    </button>
  );
}
