import { ControlButton, Controls, useReactFlow } from '@xyflow/react';
import { Shrink, SquarePlus } from 'lucide-react';
import type { ReactNode } from 'react';

import { WHOLE_GRAPH_FIT } from '../../lib/canvas-zoom';
import './flow-touch.css';

/**
 * The control rail BOTH canvases carry, bottom left like n8n's: a "+" (when the
 * page can add), the zoom / fit panel (the automations canvas and the
 * `/workflows` editor): React Flow's own controls plus "fit whole graph", the
 * explicit control `lib/canvas-zoom.ts` promises beside the readable opening
 * fit. One component, so the two cannot drift; `flow-touch.css` lifts every
 * button to 44px on a touch screen.
 */
/**
 * React Flow paints the buttons from `--xy-controls-*`, whose defaults are a
 * near-white button: on a dark theme the panel was a bright strip. Mapped to
 * theme tokens here; `--bg-primary` because it is solid in every theme (a
 * floating panel must never be see-through), and the hover is mixed onto it.
 */
const THEMED =
  '[--xy-controls-button-background-color:var(--bg-primary)] ' +
  '[--xy-controls-button-background-color-hover:color-mix(in_srgb,var(--text-primary)_10%,var(--bg-primary))] ' +
  '[--xy-controls-button-color:var(--text-secondary)] ' +
  '[--xy-controls-button-color-hover:var(--text-primary)] ' +
  '[--xy-controls-button-border-color:var(--border-default)]';

export default function CanvasControls({ showInteractive = true, fitTitle, className = '', onAdd, children }: {
  showInteractive?: boolean;
  /** Tooltip of the fit-whole-graph button, in the canvas's own word ("graph", "workflow"). */
  fitTitle: string;
  className?: string;
  /** The rail's "+": open the add-node palette at this screen point (beside the button). Absent, no "+". */
  onAdd?: (screen: { x: number; y: number }) => void;
  /** More rail buttons (the canvas's Tidy), after zoom and fit. */
  children?: ReactNode;
}) {
  const { fitView } = useReactFlow();
  return (
    <Controls showInteractive={showInteractive} className={`canvas-controls ${THEMED} ${className}`}>
      {onAdd && (
        <ControlButton
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAdd({ x: r.right + 8, y: r.top });
          }}
          title="Add a node"
          aria-label="Add a node"
        >
          {/* The rail fills its icons (xyflow CSS); a filled square-plus reads as a black box. */}
          <SquarePlus style={{ fill: 'none' }} />
        </ControlButton>
      )}
      <ControlButton onClick={() => void fitView(WHOLE_GRAPH_FIT)} title={fitTitle} aria-label="fit whole graph">
        <Shrink />
      </ControlButton>
      {children}
    </Controls>
  );
}
