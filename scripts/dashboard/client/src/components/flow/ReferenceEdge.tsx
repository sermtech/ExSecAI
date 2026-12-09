import { memo, useState } from 'react';
import { EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';

import type { ReferenceEdgeData } from '../../lib/flow-graph';
import { useReferenceHighlight } from '../../lib/reference-highlight';

/**
 * A REFERENCE LINE: "this node's setting reads that node's data".
 *
 * Drawn apart from a flow edge on purpose -- thin, dotted, curved out through the
 * cards' right edge, a small dot at the consumer instead of an arrowhead (data is
 * read, not sent). It is never part of the graph: not selectable, not deletable,
 * never saved (`flow-graph.ts#referenceEdges`). A reference the loader would
 * refuse (`problem`) is drawn in the error colour and says why on hover.
 *
 * Hovering lights both endpoint cards and shows which setting(s) hold the
 * reference. The hit area is a wide invisible stroke with its own
 * `pointer-events`, because React Flow switches pointer events off on an edge
 * that cannot be selected. No motion at all, so nothing to drop under
 * `prefers-reduced-motion`.
 */
function ReferenceEdgeComponent({ source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const { settings, problem } = data as unknown as ReferenceEdgeData;
  const { highlight, clear } = useReferenceHighlight();
  const [hover, setHover] = useState(false);
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.5 });

  const enter = () => { setHover(true); highlight([source, target]); };
  const leave = () => { setHover(false); clear(); };

  return (
    <>
      <g
        data-reference={`${source}>${target}`}
        data-reference-problem={problem ? 'true' : undefined}
        className={`flow-reference ${problem ? 'flow-reference-problem' : ''} ${hover ? 'flow-reference-hover' : ''}`}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        <path d={path} fill="none" className="flow-reference-path" />
        <circle cx={targetX} cy={targetY} r={3} className="flow-reference-dot" />
        <path d={path} fill="none" stroke="transparent" strokeWidth={14} style={{ pointerEvents: 'stroke' }} />
      </g>
      {hover && (
        <EdgeLabelRenderer>
          <span
            data-reference-label={`${source}>${target}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            className={`nodrag nopan pointer-events-none absolute z-sticky max-w-[260px] rounded-[5px] border bg-surface-2 px-1.5 py-0.5 text-micro ${
              problem
                ? 'border-err/50 text-err'
                : 'border-line text-fg-2'
            }`}
          >
            {settings.map((s) => (
              <div key={s.setting} className="truncate font-mono">{s.setting}</div>
            ))}
            {problem && <div className="font-semibold">{problem}</div>}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export default memo(ReferenceEdgeComponent);
