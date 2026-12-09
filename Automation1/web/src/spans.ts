import type { SourceSpan } from "./contracts.js";

/**
 * Compute source spans from the source TEXT by marker search -- never from
 * hand-numbered coordinates. Each marker is a substring that must exist in
 * exactly one source line; the span is anchored at the marker's position.
 *
 * The content-drift test (test/web-safety or workspace-drift) asserts every
 * node's claimed line contains its marker, so hand-maintained coordinates
 * cannot silently rot.
 */
export interface SpanMarker {
  nodeId: string;
  marker: string;
}

export function computeSourceSpans(
  sourceText: string,
  markers: SpanMarker[],
): Map<string, SourceSpan> {
  const lines = sourceText.split("\n");
  const spans = new Map<string, SourceSpan>();

  for (const { nodeId, marker } of markers) {
    const lineIndex = lines.findIndex((line) => line.includes(marker));
    if (lineIndex < 0) {
      throw new Error(`Marker not found in source for node ${nodeId}: "${marker}"`);
    }
    const line = lines[lineIndex];
    const column = line.indexOf(marker) + 1;
    const start = lines.slice(0, lineIndex).reduce((sum, part) => sum + part.length + 1, 0) + column - 1;
    spans.set(nodeId, {
      start,
      end: start + marker.length,
      line: lineIndex + 1,
      column,
    });
  }
  return spans;
}