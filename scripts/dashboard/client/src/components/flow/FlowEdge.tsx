import { memo, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { Plus, Trash2 } from 'lucide-react';

import { useNodeActions } from '../../lib/node-actions';
import { edgeItemLabel, edgeVisual, useEdgeRun, useNodeRun } from '../../lib/run-overlay';

// The hover bar's keys (`NodeHoverBar`): 24px for a mouse, 44px for a finger (Rule H2).
const BUTTON =
  "nodrag nopan relative grid h-6 w-6 place-items-center rounded-[5px] text-fg-2 before:absolute before:inset-0 before:content-[''] " +
  'hover:bg-[var(--surface-wash)] hover:text-fg focus-visible:outline focus-visible:outline-2 ' +
  'focus-visible:outline-[var(--border-focus)] coarse:h-11 coarse:w-11';

/**
 * The canvas's one edge: an n8n-style bezier that reads its RUN state from the
 * overlay store, so a run can light, dim and count an edge without the edge
 * object -- and therefore the layout -- changing.
 *
 * - FIRED (the executor recorded it): solid accent stroke, plus a pill with the
 *   source's item count ("1 item" included, as n8n shows it). It MARCHES only while
 *   the node it feeds is running (`flow-edge-running`; the CSS drops the motion under
 *   `prefers-reduced-motion`).
 * - DEAD (the branch went the other way, the loop was done, no error to route):
 *   dashed and dimmed.
 * - No entry: the neutral edge, exactly as before a run.
 *
 * A curve has no straight run, so two ports of one node no longer need their own
 * bend lanes to stay apart: each leaves from its own handle and the curves diverge
 * (BUILD-24). A smoothstep forced an S-kink on any short span.
 *
 * Which port fired is the EXECUTOR's decision; this component only draws it.
 *
 * EDITABLE ONLY: hovering the edge (or selecting it, which is how a tap shows it on a
 * touch screen) puts a "+" and a trash key at its middle, like n8n (canvas slice 4).
 * "+" asks the page to insert a node ON the edge (`graph-edit.ts#insertBetween`, one
 * draft edit); trash goes through the canvas's own deletion, the same path as the
 * Delete key. The bar counts as part of the edge for hover, so moving onto it keeps it.
 */
function FlowEdgeComponent({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, data, interactionWidth,
  sourceHandleId, targetHandleId, selected,
}: EdgeProps) {
  const actions = useNodeActions();
  const [overEdge, setOverEdge] = useState(false);
  const [overBar, setOverBar] = useState(false);
  const showBar = actions.editable && (!!selected || overEdge || overBar);
  const runKey = (data as { runKey?: string } | undefined)?.runKey ?? '';
  const state = useEdgeRun(runKey);
  const from = useNodeRun(source);
  const to = useNodeRun(target);
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const { className } = edgeVisual(state, to?.status ?? null);
  const count = state === 'fired' ? edgeItemLabel(from?.items ?? null) : null;

  return (
    <>
      <g data-edge-hover={id} onMouseEnter={() => setOverEdge(true)} onMouseLeave={() => setOverEdge(false)}>
        <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} className={className} interactionWidth={interactionWidth} />
      </g>
      {count && !showBar && (
        <EdgeLabelRenderer>
          <span
            data-edge-count={runKey}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            className="nodrag nopan pointer-events-none absolute rounded-[5px] border border-line bg-surface-2 px-1.5 py-px text-micro font-semibold text-fg-2"
          >
            {count}
          </span>
        </EdgeLabelRenderer>
      )}
      {showBar && (
        <EdgeLabelRenderer>
          {/* Positioned by the outer box; the inner one undoes the zoom (`flow-touch.css`), which an inline transform would override. */}
          <div
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            className="nodrag nopan pointer-events-auto absolute z-sticky"
            onMouseEnter={() => setOverBar(true)}
            onMouseLeave={() => setOverBar(false)}
          >
          <div
            role="toolbar"
            aria-label={`actions for connection ${source} to ${target}`}
            data-edge-toolbar={id}
            className="flow-touch-scale-center flex items-center gap-0.5 rounded-[7px] border border-line bg-bg p-0.5 shadow-md coarse:gap-2"
          >
            <button
              type="button"
              className={BUTTON}
              aria-label="insert node on connection"
              title="Insert a node here"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                actions.onInsertOnEdge(
                  { source, target, sourceHandle: sourceHandleId ?? null, targetHandle: targetHandleId ?? null },
                  { x: r.left + r.width / 2, y: r.bottom },
                );
              }}
            >
              <Plus className="h-3 w-3" />
            </button>
            <button type="button" className={`${BUTTON} hover:!text-err`} aria-label="delete connection" title="Delete this connection" onClick={() => actions.onDeleteEdge(id)}>
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export default memo(FlowEdgeComponent);
