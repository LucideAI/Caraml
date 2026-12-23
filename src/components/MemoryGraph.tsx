import { useEffect, useMemo, useRef, useState } from 'react';
import type { MemoryState } from '../types';
import {
  FRAME_HEADER_HEIGHT, LABEL_HEIGHT, layoutMemory, pointerY,
} from '../utils/memoryLayout';
import type { PlacedBlock, PlacedFrame } from '../utils/memoryLayout';

const MIN_SCALE = 0.55;

interface MemoryGraphProps {
  memory: MemoryState;
  /** Blocks and slots to highlight, as in `DebugState.changes`. */
  changes?: string[];
  /** Largest scale allowed when the graph is smaller than its container. */
  maxScale?: number;
}

/** Draws variables and heap blocks as boxes and arrows, scaled to the width available. */
export function MemoryGraph({ memory, changes, maxScale = 1 }: MemoryGraphProps) {
  const layout = useMemo(() => layoutMemory(memory), [memory]);
  const changed = useMemo(() => new Set(changes), [changes]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const scale = available > 0
    ? Math.min(maxScale, Math.max(MIN_SCALE, available / layout.width))
    : 1;

  return (
    <div ref={containerRef} className="w-full overflow-x-auto">
      <svg
        className="memory-graph block"
        role="img"
        aria-label="Variables and the heap blocks they point to"
        width={layout.width * scale}
        height={layout.height * scale}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
      >
        <defs>
          <marker id="memory-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 0.8 L 8 4 L 0 7.2 z" className="memory-arrowhead" />
          </marker>
          <marker id="memory-arrow-changed" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 0.8 L 8 4 L 0 7.2 z" className="memory-arrowhead-changed" />
          </marker>
        </defs>
        {layout.frames.map((frame) => (
          <Frame key={frame.depth} frame={frame} changed={changed} current={frame.depth === memory.frames.length - 1 && frame.depth > 0} />
        ))}
        {layout.edges.map((edge) => {
          const isChanged = changed.has(edge.source);
          return (
            <path
              key={edge.key}
              d={edge.path}
              className={`memory-edge${edge.source.startsWith('frame') ? ' memory-edge-variable' : ''}${isChanged ? ' memory-edge-changed' : ''}`}
              markerEnd={`url(#memory-arrow${isChanged ? '-changed' : ''})`}
            />
          );
        })}
        {/* Above the arrows, so that values stay readable where they cross. */}
        {layout.blocks.map((block) => <Block key={block.id} block={block} changed={changed} />)}
      </svg>
    </div>
  );
}

function Frame({ frame, changed, current }: { frame: PlacedFrame; changed: Set<string>; current: boolean }) {
  const { x, y, width, height } = frame;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} rx={6} className={current ? 'memory-frame memory-frame-current' : 'memory-frame'} />
      <text x={x + 9} y={y + FRAME_HEADER_HEIGHT - 7} className="memory-frame-name">
        {frame.name}
        {frame.line !== undefined && <tspan className="memory-dim" dx={6}>line {frame.line}</tspan>}
      </text>
      {frame.variables.map((v) => {
        const isChanged = changed.has(`frame:${frame.depth}:${v.name}`);
        return (
          <g key={v.name}>
            <title>{`${v.name} : ${v.type}`}</title>
            {isChanged && <rect x={x + 3} y={v.y - 10} width={width - 6} height={20} rx={4} className="memory-changed" />}
            <text x={x + 9} y={v.y + 4} className="memory-variable">{v.name}</text>
            {v.slot.target === undefined
              ? <text x={x + width - 9} y={v.y + 4} textAnchor="end" className="memory-value-text">{v.slot.text}</text>
              : <circle cx={x + width - 12} cy={v.y} r={3} className="memory-dot" />}
          </g>
        );
      })}
    </g>
  );
}

function Block({ block, changed }: { block: PlacedBlock; changed: Set<string> }) {
  const { x, y, width, height, label, fields, omitted } = block;
  const top = y + (label ? LABEL_HEIGHT : 0);
  const boxHeight = height - (label ? LABEL_HEIGHT : 0);
  const isNew = changed.has(`block:${block.id}`);
  return (
    <g className={`memory-block memory-${block.kind}${isNew ? ' memory-block-new' : ''}`}>
      {label && <text x={x + 2} y={y + LABEL_HEIGHT - 5} className="memory-label">{label}</text>}
      <rect x={x} y={top} width={width} height={boxHeight} rx={5} className="memory-box" />
      {fields.map((field, i) => {
        const left = x + field.x;
        const center = left + field.width / 2;
        const named = field.name !== undefined;
        return (
          <g key={i}>
            {changed.has(`block:${block.id}:${i}`) && (
              <rect x={left + 2} y={top + 2} width={field.width - 4} height={boxHeight - 4} rx={3} className="memory-changed" />
            )}
            {i > 0 && <line x1={left} x2={left} y1={top} y2={top + boxHeight} className="memory-separator" />}
            {named && <text x={center} y={top + 11} textAnchor="middle" className="memory-field-name">{field.name}</text>}
            {field.slot.target === undefined
              ? (
                <text
                  x={center} y={top + (named ? 26 : boxHeight / 2 + 4)} textAnchor="middle"
                  className={field.slot.text === '[]' ? 'memory-value-text memory-dim' : 'memory-value-text'}
                >
                  {field.slot.text}
                </text>
              )
              : <circle cx={center} cy={pointerY(block)} r={3} className="memory-dot" />}
          </g>
        );
      })}
      {omitted !== undefined && (
        <text x={x + width - 17} y={top + boxHeight / 2 + 4} textAnchor="middle" className="memory-field-name">+{omitted}</text>
      )}
    </g>
  );
}
