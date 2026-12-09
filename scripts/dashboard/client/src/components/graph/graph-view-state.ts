/**
 * Pure decisions behind the Memory graph view, kept out of the components so
 * each one can be tested without a WebGL canvas.
 */
import { ApiError } from '../../lib/api/base';

/** The type a node is filtered, coloured and counted by. Missing -> 'unknown'. */
export function entityTypeOf(node: { entity_type?: string | null }): string {
  return node.entity_type?.toLowerCase() || 'unknown';
}

export interface CameraInput {
  /** The node the camera should show, if any. */
  selectedNodeId: string | null;
  /** The node the camera last moved to (null after a reset). */
  lastTarget: string | null;
  /** True once the layout worker has positioned the CURRENT graph. */
  layoutReady: boolean;
  /** The node's display position, or undefined when the node is not drawn. */
  node: { x: number; y: number } | undefined;
  /** The camera's current state. */
  camera: { x: number; y: number; ratio: number };
}

export type CameraStep = { kind: 'none' } | { kind: 'reset' } | { kind: 'goto' };

const finite = (...n: number[]) => n.every(Number.isFinite);

/**
 * What the camera should do now (LIBB-03). A camera that is not finite can
 * never show anything again -- zoom and re-layout keep it NaN -- so it is
 * reset first. Otherwise it moves only once the layout has placed the node:
 * a move made before that aims at a random seed position the layout then
 * throws away.
 */
export function cameraStep(i: CameraInput): CameraStep {
  if (!finite(i.camera.x, i.camera.y, i.camera.ratio)) return { kind: 'reset' };
  if (!i.layoutReady || !i.selectedNodeId || i.selectedNodeId === i.lastTarget) return { kind: 'none' };
  if (!i.node || !finite(i.node.x, i.node.y)) return { kind: 'none' };
  return { kind: 'goto' };
}

export type EmptyReason = 'none' | 'no-data' | 'min-mentions' | 'filters';

/**
 * Why the drawn graph is empty, so a filter that hides everything is never
 * presented as "no data -- run enrichment" (LIBB-15).
 */
export function graphEmptyReason(i: {
  /** Nodes the server returned for the current min-mentions / superseded query. */
  loaded: number;
  /** Nodes left after focus, document and type filters. */
  shown: number;
  minMentionCount: number;
  /** Entities in the whole graph (stats), when known. */
  total: number | undefined;
}): EmptyReason {
  if (i.shown > 0) return 'none';
  if (i.loaded > 0) return 'filters';
  if (i.minMentionCount > 0 && (i.total === undefined || i.total > 0)) return 'min-mentions';
  return 'no-data';
}

/** True when a request failed because the thing asked for does not exist. */
export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/**
 * One readable line for a failed request: the server's own `error` field when
 * it sent one, else the status, never a raw body dump.
 */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    const said = typeof err.body?.error === 'string' ? err.body.error : '';
    return said ? `${said} (HTTP ${err.status})` : `The server answered HTTP ${err.status}.`;
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Unknown error.';
}

/** Provenance text arrives joined with "<SEP>"; show it as separate lines (LIBB-29). */
export function splitProvenance(text: string): string[] {
  return text.split(/\s*<SEP>\s*/).map(s => s.trim()).filter(Boolean);
}
