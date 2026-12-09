/**
 * Pure helper for the Space chat dock's context-chips row. Maps staged
 * context items (a card or the whole space) to a short display label, e.g.
 * `{kind:'card', title:'Quiz'} -> 'card: Quiz'`. No React, no side effects --
 * kept pure and unit-testable per the plan.
 */

export type StagedScope = 'element' | 'class' | 'block' | 'lesson' | 'course' | 'card' | 'space';

export interface StagedContext {
  // Lesson scopes (element/class/block/lesson/course) plus the legacy Space
  // scopes (card/space) the same dock served before the Lesson View.
  kind: StagedScope;
  /** Stable identity for the chip (widget id for a card, space id for the
   *  whole space) so callers can target removal without re-deriving it. */
  id: string;
  title: string;
}

export interface DockContextChip {
  id: string;
  label: string;
}

/** Maps staged context entries to removable chip labels for the dock's
 *  context row. Returns an empty array when nothing is staged (hides the row). */
export function dockContextChips(staged: StagedContext[]): DockContextChip[] {
  return staged.map((item) => ({
    id: item.id,
    label: `${item.kind}: ${item.title}`,
  }));
}
