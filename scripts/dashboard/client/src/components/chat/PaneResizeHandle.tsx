import { useRef } from 'react';

export interface PaneResizeHandleProps {
  /** Which edge of the pane this sits on: a left pane grows rightward, a right pane leftward. */
  side: 'left' | 'right';
  /** The pane element whose width the drag previews. */
  paneRef: React.RefObject<HTMLDivElement | null>;
  width: number;
  min: number;
  max: number;
  /** Called ONCE per drag, on release -- the width is persisted server-side, so not per move. */
  onCommit: (width: number) => void;
  /** Double-click: back to the default width. */
  onReset: () => void;
  label: string;
}

/**
 * The inner-edge drag handle of a pushed side pane (mock D: "drag an inner edge
 * to resize a pane; double-click resets"). The drag previews by writing the
 * pane element's width directly and commits once on pointer-up, because
 * `useChatPanes` persists every change through PUT /api/settings.
 */
export default function PaneResizeHandle({ side, paneRef, width, min, max, onCommit, onReset, label }: PaneResizeHandleProps) {
  const drag = useRef<{ startX: number; startWidth: number; last: number } | null>(null);

  const widthAt = (clientX: number) => {
    const d = drag.current!;
    const delta = side === 'left' ? clientX - d.startX : d.startX - clientX;
    return Math.min(max, Math.max(min, d.startWidth + delta));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={`${label} (double-click resets)`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { startX: e.clientX, startWidth: width, last: width };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.last = widthAt(e.clientX);
        if (paneRef.current) paneRef.current.style.width = `${drag.current.last}px`;
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        const final = drag.current.last;
        drag.current = null;
        if (final !== width) onCommit(final);
      }}
      onDoubleClick={onReset}
      className={`absolute top-0 bottom-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-[color-mix(in_srgb,var(--accent-primary)_30%,transparent)] ${
        side === 'left' ? 'right-0 translate-x-1/2' : 'left-0 -translate-x-1/2'
      }`}
    />
  );
}
