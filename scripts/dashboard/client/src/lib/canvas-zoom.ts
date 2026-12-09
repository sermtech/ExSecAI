/**
 * How a node graph opens, and how it shows you everything when you ask.
 *
 * TWO QUESTIONS, TWO ANSWERS, and a canvas needs both. "What is this thing?" is
 * answered by a view you can READ, even if most of the graph is off to the
 * right. "What SHAPE is it?" is answered by the whole graph at once, even if the
 * labels go small. One setting cannot serve both, and each canvas previously
 * picked a different single answer:
 *
 *   - `FlowCanvas` floored the fit at 0.65 and opened readable -- 3 of the
 *     owner's 14 `priority-inbox` nodes inside the pane, and pressing fit only
 *     reached 7, because the control respects the same floor.
 *   - `WorkflowEditor` passed no fit options at all, so it fitted down to its own
 *     `minZoom` of 0.3: 2 of 28 nodes in the pane and labels at an EFFECTIVE
 *     4.8px. Measured in a real browser on 2026-09-18. It read as an empty
 *     canvas with two specks.
 *
 * So the floor lives here, once, and both canvases get both behaviours: the
 * OPENING fit respects it, and an explicit "fit whole graph" control ignores it.
 *
 * Do not re-hardcode a floor in a canvas. `lib/canvas-zoom.test.ts` fails if
 * either file grows its own `fitViewOptions={{ ... }}` again -- two copies of
 * this number is how the two canvases came to disagree in the first place.
 */

/**
 * Node label text is 16px; the viewport transform scales it. 0.65 renders it at
 * about 10px, which is small and legible. 0.3 renders it at 4.8px, which is not.
 */
export const READABLE_MIN_ZOOM = 0.65;

/** The opening view: readable, and panned if the graph is wider than the pane. */
export const READABLE_FIT = {
  padding: 0.12,
  minZoom: READABLE_MIN_ZOOM,
  maxZoom: 1.1,
} as const;

/**
 * The view an explicit control gives: the WHOLE graph, however small. A user who
 * pressed "fit everything" asked for the shape and is entitled to get it.
 */
export const WHOLE_GRAPH_FIT = {
  padding: 0.12,
  minZoom: 0.05,
  duration: 300,
} as const;

/**
 * The component-level floor, which must sit at or below `WHOLE_GRAPH_FIT`'s --
 * React Flow clamps `fitView` to the component's own `minZoom`, so a higher one
 * silently truncates the explicit fit. That clamp is why the 28-node workflow
 * stopped at 23 of 28 visible with `minZoom={0.3}`.
 */
export const ABSOLUTE_MIN_ZOOM = 0.05;
