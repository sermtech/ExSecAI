import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clampPx, splitAria, SPLIT_STEP, type PaneGeometry } from './pane-split';

/*
 * The divider between Pages and Workspaces (approved mock round 2): an
 * edge-to-edge hairline with a centred grip (>= 3:1 on the sidebar in both
 * themes), a 9px hit zone, `cursor: row-resize`, and `role="separator"` with its
 * value. The parts are drawn by `.sb-divider` in index.css (pseudo-elements).
 *
 * A drag moves the pane live through `onDrag` and writes the split ONCE, on
 * release (a click without a move writes nothing). ArrowUp / ArrowDown move it
 * a step (Shift: four), Home / End to its limits; Enter and a double-click reset
 * it to the default.
 */
export function PaneDivider({ geom, px, isDefault, controls, onDrag, onCommit, onReset }: {
  geom: PaneGeometry;
  /** The Pages body height now (live while dragging). */
  px: number;
  isDefault: boolean;
  controls: string;
  onDrag: (px: number | null) => void;
  onCommit: (px: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ y: number; px: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    drag.current = { y: e.clientY, px, moved: false };
    setDragging(true);
    onDrag(px);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(e.clientY - d.y) >= 2) d.moved = true;
    onDrag(clampPx(geom, d.px + e.clientY - d.y));  };
  const finish = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    onDrag(null);
    if (commit && d.moved) onCommit(clampPx(geom, d.px + e.clientY - d.y));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 4 * SPLIT_STEP : SPLIT_STEP;
    if (e.key === 'ArrowUp') onCommit(px - step);
    else if (e.key === 'ArrowDown') onCommit(px + step);
    else if (e.key === 'Home') onCommit(0);
    else if (e.key === 'End') onCommit(Number.MAX_SAFE_INTEGER);
    else if (e.key === 'Enter') onReset();
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-controls={controls}
      aria-label="Resize Pages and Workspaces"
      title="Drag to resize. Double-click to reset."
      {...splitAria(geom, px, isDefault)}
      data-dragging={dragging ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, true)}
      onPointerCancel={(e) => finish(e, false)}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className="sb-divider"
    >
      <span className="sb-divider-grip" aria-hidden="true" />
    </div>
  );
}
