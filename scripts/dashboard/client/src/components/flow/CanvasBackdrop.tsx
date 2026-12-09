import { Background, BackgroundVariant, MiniMap, type Node } from '@xyflow/react';

/**
 * The dotted background and the themed minimap, shared by every canvas in the
 * app (the automation canvas and the workflow editor). Render it inside
 * `<ReactFlow>`. The two hand-rolled copies had drifted (dot gap 16 vs 18, the
 * minimap's corner offset on one only); one copy cannot.
 */
export default function CanvasBackdrop({ nodeColor = 'var(--text-muted)' }: {
  nodeColor?: string | ((node: Node) => string);
}) {
  return (
    <>
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} className="opacity-40" />
      <MiniMap
        pannable
        zoomable
        // Sized and masked explicitly. The default is a large panel whose mask
        // is white, which on a light theme is a blank rectangle over a quarter
        // of the canvas -- it read as a rendering failure rather than a minimap.
        style={{ width: 170, height: 110 }}
        maskColor="color-mix(in srgb, var(--bg-primary) 62%, transparent)"
        // Not on a phone-width touch screen: 170x110 is a quarter of that canvas, and it
        // sat on top of the zoom row.
        className="!bottom-3 !right-3 !rounded-lg !border !border-line !bg-surface-2 coarse:max-sm:!hidden"
        nodeColor={nodeColor}
      />
    </>
  );
}
