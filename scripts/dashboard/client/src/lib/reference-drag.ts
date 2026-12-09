/**
 * Dragging a field from the node view's Input or Output pane onto a template
 * setting -- the wire format, and the checks at both ends.
 *
 * NO GRAMMAR IS DEFINED HERE. Which node a field may be dragged from is
 * `lib/references.ts#referenceRootFor` (ancestors only, writable ids only); which
 * keys may appear is the same `isSegment` that `flattenPaths` filters with. This
 * file only joins segments into text those functions already accept, and refuses
 * a payload that is not exactly that shape.
 *
 * The payload is the expression WITHOUT braces (`review.items[0].name`), the same
 * contract as the picker's `onInsert`; wrapping stays with `referenceText`.
 */

import { isSegment, type ReferenceGroup } from './references';
import type { Seg } from './value-schema';

/** The DataTransfer type. A custom type, so a drop on any other input inserts nothing. */
export const REF_MIME = 'application/x-exsecai-ref';

/** `root.a[0].b`, or null when any part cannot be written in a reference. */
export function pathToExpr(root: string, segments: readonly Seg[]): string | null {
  if (!isSegment(root)) return null;
  let out = root;
  for (const s of segments) {
    if (typeof s === 'number') {
      if (!Number.isInteger(s) || s < 0) return null;
      out += `[${s}]`;
    } else {
      if (!isSegment(s)) return null;
      out += `.${s}`;
    }
  }
  return out;
}

const EXPR = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[\d+\])*$/;

/** Does this drag carry one of ours? (Only the types are readable while dragging.) */
export function carriesReference(dt: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(dt.types).includes(REF_MIME);
}

/** The dragged expression, or null when absent or not a plain reference path. */
export function readDraggedRef(dt: Pick<DataTransfer, 'getData'>): string | null {
  const raw = dt.getData(REF_MIME);
  return EXPR.test(raw) ? raw : null;
}

/**
 * May this expression be dropped into THIS setting? Its root must be one the
 * setting's own reference groups offer. The drag source already refuses a
 * non-ancestor; this is the second gate, so a payload from anywhere else (another
 * node view, a hand-made drag) still cannot put in a reference the loader would
 * refuse.
 */
export function dropAllowed(expr: string, groups: ReferenceGroup[]): boolean {
  const root = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(expr)?.[0];
  return root !== undefined && groups.some((g) => g.entries.some((e) => e.expr === root));
}
