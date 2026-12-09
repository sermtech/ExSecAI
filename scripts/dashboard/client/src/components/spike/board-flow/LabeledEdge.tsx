import { useEffect, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { X } from 'lucide-react';

import { useBoardActions } from './boardActions';

/**
 * A mind-map connection: a curve with a label you can actually write on.
 *
 * The deleted `LearnCanvas` asked for the label with `window.prompt` at the
 * moment of connection. That is a modal browser dialog in the middle of a drag,
 * it cannot be re-opened to correct a typo, and Firefox lets a user suppress it
 * entirely -- at which point connecting two cards silently produces a blank
 * edge. Here the edge is created immediately and the label is an inline field on
 * the canvas: a new edge opens it focused, and a double-click reopens it.
 */
export default function LabeledEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected,
}: EdgeProps) {
  const { setEdgeLabel, deleteEdge } = useBoardActions();
  const label = typeof data?.label === 'string' ? data.label : '';
  const autoEdit = data?.autoEdit === true;

  const [editing, setEditing] = useState(autoEdit);
  const [draft, setDraft] = useState(label);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);

  const [path, labelX, labelY] = getBezierPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
  });

  const commit = () => {
    setEditing(false);
    if (draft !== label) setEdgeLabel(id, draft.trim());
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: selected ? 'var(--accent-primary)' : 'var(--border-focus)',
          strokeWidth: selected ? 2.2 : 1.8,
        }}
      />
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan absolute"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
        >
          {editing ? (
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') { setDraft(label); setEditing(false); }
              }}
              placeholder="leads to..."
              aria-label="Connection label"
              className="w-[140px] rounded-full border border-[var(--accent-primary)] bg-[var(--bg-input)] px-2.5 py-1 text-center text-micro text-[var(--text-primary)] outline-none"
            />
          ) : (
            <div className="group/edge flex items-center gap-1">
              <button
                type="button"
                onDoubleClick={() => { setDraft(label); setEditing(true); }}
                onClick={(e) => { if (e.detail === 0) { setDraft(label); setEditing(true); } }}
                title="Double-click to rename"
                className={`rounded-full border px-2 py-[3px] text-micro font-medium transition-press ${
                  label
                    ? 'border-[var(--border-default)] bg-[var(--bg-tertiary)] text-[var(--text-secondary)]'
                    : 'border-dashed border-[var(--border-hover)] bg-[var(--bg-tertiary)] text-[var(--text-muted)]'
                } hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)]`}
              >
                {label || 'label'}
              </button>
              <button
                type="button"
                onClick={() => deleteEdge(id)}
                title="Remove connection"
                aria-label="Remove connection"
                className="grid h-[18px] w-[18px] place-items-center rounded-full border border-[var(--border-default)] bg-[var(--bg-tertiary)] text-[var(--text-muted)] opacity-0 transition-press group-hover/edge:opacity-100 hover:border-[var(--status-error)] hover:text-[var(--status-error)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
