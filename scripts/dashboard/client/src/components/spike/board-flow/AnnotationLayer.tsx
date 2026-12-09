import { useCallback, useRef, useState } from 'react';
import { useViewport } from '@xyflow/react';

import { pointsToPath, screenToFlow, simplify, viewportTransform } from './annotationMath';
import type { BoardAnnotation } from './types';

interface AnnotationLayerProps {
  annotations: BoardAnnotation[];
  editable: boolean;
  color: string;
  onCommit: (stroke: BoardAnnotation) => void;
}

/**
 * Freehand ink, GLUED TO THE BOARD.
 *
 * The recovered `learn/AnnotationLayer.tsx` stored `e.clientX - rect.left` and
 * drew it into an untransformed full-pane `<svg>`, so every stroke was a
 * transparency taped over the monitor: pan and the ink stayed while the cards
 * left. Here the points are converted to FLOW coordinates on capture
 * (`screenToFlow`) and the whole stroke group carries the live viewport
 * transform, which is the same transform React Flow applies to the nodes. Ink
 * drawn around a card stays around that card at any pan or zoom.
 *
 * Stroke width is in flow units on purpose -- ink belongs to the paper, so it
 * thickens when you zoom into the paper.
 */
export default function AnnotationLayer({ annotations, editable, color, onCommit }: AnnotationLayerProps) {
  const viewport = useViewport();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draft, setDraft] = useState<[number, number][] | null>(null);

  const flowPoint = useCallback((e: React.PointerEvent): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) throw new Error('AnnotationLayer: pointer event before the svg was measured');
    return screenToFlow({ x: e.clientX, y: e.clientY }, rect, viewport);
  }, [viewport]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (!editable || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
    setDraft([flowPoint(e)]);
  }, [editable, flowPoint]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!editable) return;
    setDraft((prev) => (prev ? [...prev, flowPoint(e)] : prev));
  }, [editable, flowPoint]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!editable || !draft) return;
    try { (e.currentTarget as SVGElement).releasePointerCapture(e.pointerId); } catch { /* already released */ }
    const points = simplify(draft);
    if (points.length >= 2) {
      onCommit({
        id: `ink-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        points,
        color,
        // 2.4 screen px at zoom 1, and it scales with the board from there.
        width: 2.4,
      });
    }
    setDraft(null);
  }, [editable, draft, color, onCommit]);

  return (
    <svg
      ref={svgRef}
      aria-hidden={!editable}
      className="absolute inset-0 h-full w-full"
      style={{
        pointerEvents: editable ? 'auto' : 'none',
        touchAction: 'none',
        cursor: editable ? 'crosshair' : 'default',
        zIndex: 5,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <g transform={viewportTransform(viewport)}>
        {annotations.map((a) => (
          <path
            key={a.id}
            d={pointsToPath(a.points)}
            fill="none"
            stroke={a.color}
            strokeWidth={a.width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
        {draft && draft.length >= 2 && (
          <path
            d={pointsToPath(draft)}
            fill="none"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.75}
          />
        )}
      </g>
    </svg>
  );
}
