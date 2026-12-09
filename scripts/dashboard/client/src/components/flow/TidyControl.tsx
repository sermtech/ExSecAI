import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { ControlButton, useReactFlow, useStore, useUpdateNodeInternals, type Edge, type Node } from '@xyflow/react';
import { ArrowDown, ArrowRight, LayoutGrid, SlidersHorizontal, Undo2, WrapText } from 'lucide-react';

import { WHOLE_GRAPH_FIT } from '../../lib/canvas-zoom';
import { tidyLayout, type FlowDirection, type TidyOptions, type TidyResult } from '../../lib/flow-autolayout';

/**
 * TIDY: direction, wrap and spacing, then one ELK pass over what is drawn now.
 * ONE control for both canvases -- the automations canvas and the `/workflows`
 * editor -- so the two cannot drift into two different "auto layouts" again.
 *
 * Render it INSIDE `<CanvasControls>` (canvas slice 2): it draws rail buttons --
 * Tidy up, Layout options, Undo -- in the bottom-left control rail, n8n's place for
 * canvas controls, and the direction / Wrap / spacing choices in a flyout beside
 * the rail, so nothing sits over the top of the graph.
 * The DIRECTION belongs to the parent, because the parent provides
 * `FlowDirectionContext` around the whole canvas; this reports every applied
 * layout through `onApplied` and the parent stores and persists it.
 *
 * Undo puts back the positions, the parents' sizes AND the direction from
 * before -- the last Tidy only, which is the one a person is judging.
 */

export type TidyChoice = Omit<TidyOptions, 'aspectRatio' | 'container'>;

export interface AppliedLayout extends TidyResult {
  direction: FlowDirection;
}

/** What is on the canvas now, in the shape a Tidy produces -- the Undo snapshot. */
function snapshot(nodes: Node[], direction: FlowDirection): AppliedLayout {
  const parents = new Set(nodes.map((n) => n.parentId).filter(Boolean));
  const out: AppliedLayout = { positions: {}, sizes: {}, direction };
  for (const n of nodes) {
    out.positions[n.id] = { x: n.position.x, y: n.position.y };
    const width = n.width ?? n.measured?.width;
    const height = n.height ?? n.measured?.height;
    if (parents.has(n.id) && width && height) out.sizes[n.id] = { width, height };
  }
  return out;
}

export default function TidyControl({ nodes, edges, setNodes, direction, onApplied, container, hidden = false }: {
  nodes: Node[];
  /** Topology only: reference lines and other decoration must not shape the layout. */
  edges: Edge[];
  setNodes: Dispatch<SetStateAction<Node[]>>;
  direction: FlowDirection;
  onApplied: (layout: AppliedLayout) => void;
  container?: TidyOptions['container'];
  /** Not drawn (something covers the canvas), but kept MOUNTED so the Undo snapshot and the choices survive. */
  hidden?: boolean;
}) {
  const { fitView } = useReactFlow();
  const paneWidth = useStore((s) => s.width);
  const paneHeight = useStore((s) => s.height);
  const updateNodeInternals = useUpdateNodeInternals();
  // Wrap on by default: it is what makes a long chain fit.
  const [choice, setChoice] = useState<TidyChoice>({ direction, wrap: true, spacing: 'compact' });
  const [before, setBefore] = useState<AppliedLayout | null>(null);
  const [busy, setBusy] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  useEffect(() => {
    if (!optionsOpen) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOptionsOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [optionsOpen]);

  // A handle that moved sides without its card changing size is invisible to
  // React Flow's resize observer; edges would keep attaching to the old side.
  const ids = nodes.map((n) => n.id).join('\n');
  useEffect(() => {
    if (ids) updateNodeInternals(ids.split('\n'));
  }, [direction, ids, updateNodeInternals]);

  const apply = useCallback((layout: AppliedLayout) => {
    setNodes((prev) => prev.map((n) => {
      const position = layout.positions[n.id];
      const size = layout.sizes[n.id];
      if (!position && !size) return n;
      return { ...n, ...(position ? { position } : {}), ...(size ? { width: size.width, height: size.height } : {}) };
    }));
    // CONTROLLED: an Undo changes the applied direction, and a picker holding its
    // own copy kept showing the undone one.
    setChoice((c) => ({ ...c, direction: layout.direction }));
    onApplied(layout);
    // Show the result whole: the question after a Tidy is "what shape is it now".
    requestAnimationFrame(() => void fitView(WHOLE_GRAPH_FIT));
  }, [setNodes, onApplied, fitView]);

  const tidy = useCallback(async () => {
    setBusy(true);
    try {
      const aspectRatio = paneWidth > 0 && paneHeight > 0 ? paneWidth / paneHeight : 1.5;
      const result = await tidyLayout(nodes, edges, { ...choice, aspectRatio, container });
      setBefore(snapshot(nodes, direction));
      apply({ ...result, direction: choice.direction });
    } finally {
      setBusy(false);
    }
  }, [choice, nodes, edges, paneWidth, paneHeight, container, direction, apply]);

  const undo = useCallback(() => {
    if (!before) return;
    apply(before);
    setBefore(null);
  }, [before, apply]);

  // Still mounted while hidden, so the Undo snapshot and the choices survive.
  if (hidden) return null;

  // A finger gets 44px boxes (Rule H2); a mouse keeps the dense row, never under 24px
  // (Rule H1). The rail buttons get the same from `flow-touch.css`.
  const btn = "relative flex items-center justify-center gap-1 rounded-md px-1.5 text-micro before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11 coarse:min-w-11 coarse:px-2.5";
  const on = 'bg-surface-2 text-fg';
  const off = 'text-fg-2 hover:bg-[var(--surface-wash)]';
  return (
    <>
      <ControlButton onClick={() => void tidy()} disabled={busy} aria-label="Tidy up" title={busy ? 'Tidying...' : 'Tidy up: lay the graph out again in the chosen direction'}>
        <LayoutGrid />
      </ControlButton>
      <ControlButton onClick={() => setOptionsOpen((o) => !o)} aria-label="Layout options" aria-expanded={optionsOpen} title="Layout options: direction, wrap and spacing for Tidy up">
        <SlidersHorizontal />
      </ControlButton>
      {before && (
        <ControlButton onClick={undo} aria-label="Undo tidy" title="Put back the layout from before the last Tidy">
          <Undo2 />
        </ControlButton>
      )}
      {optionsOpen && (
      // Beside the rail, at its foot: the rail sits bottom-left, so this opens over empty canvas edge, not the graph's top.
      <div role="group" aria-label="layout options" className="absolute bottom-0 left-full ml-2 flex items-center gap-1 whitespace-nowrap rounded-lg border border-line bg-bg p-1 shadow-sm coarse:gap-2 coarse:p-0.5">
        <button type="button" aria-pressed={choice.direction === 'DOWN'} title="Flow runs top to bottom" className={`${btn} ${choice.direction === 'DOWN' ? on : off}`} onClick={() => setChoice({ ...choice, direction: 'DOWN' })}>
          <ArrowDown className="h-3 w-3 coarse:h-5 coarse:w-5" /><span className="coarse:max-sm:sr-only">Down</span>
        </button>
        <button type="button" aria-pressed={choice.direction === 'RIGHT'} title="Flow runs left to right" className={`${btn} ${choice.direction === 'RIGHT' ? on : off}`} onClick={() => setChoice({ ...choice, direction: 'RIGHT' })}>
          <ArrowRight className="h-3 w-3 coarse:h-5 coarse:w-5" /><span className="coarse:max-sm:sr-only">Right</span>
        </button>
        {/* A switch rather than a checkbox in a label: the label owned the hit area and the
            12px box itself was the only thing a finger could be said to hit. */}
        <button
          type="button"
          role="switch"
          aria-checked={choice.wrap}
          title="Fold long chains into rows or columns so the graph fits the canvas"
          className={`${btn} ${choice.wrap ? on : off}`}
          onClick={() => setChoice({ ...choice, wrap: !choice.wrap })}
        >
          <WrapText className="h-3 w-3 coarse:h-5 coarse:w-5" /><span className="coarse:max-sm:sr-only">Wrap</span>
        </button>
        <select
          aria-label="spacing"
          value={choice.spacing}
          onChange={(e) => setChoice({ ...choice, spacing: e.target.value as TidyOptions['spacing'] })}
          className="rounded-md border border-line bg-bg px-1 py-0.5 text-micro text-fg-2 fine:min-h-6 coarse:min-h-11 coarse:text-lead coarse:max-sm:w-[6.5rem]"
        >
          <option value="compact">Compact</option>
          <option value="comfortable">Comfortable</option>
        </select>
      </div>
      )}
    </>
  );
}
