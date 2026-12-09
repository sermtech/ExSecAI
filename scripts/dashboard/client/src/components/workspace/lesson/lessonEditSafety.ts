import type { Block } from '../../../lib/types/lesson';

/**
 * Model-agnostic safety net for an in-place agent edit. After an agent turn we
 * compare the lesson's block list against the pre-edit snapshot: a legitimate
 * field edit (or an appended block) is fine, but a DELETED or REORDERED existing
 * block -- or a corrupt file (surfaced separately as a failed fetch) -- means the
 * agent broke the in-place contract and we auto-revert to the snapshot.
 *
 * Rule: every pre-edit block id must still be present, and the subsequence of the
 * post-edit ids restricted to the pre-edit ids must equal the pre-edit order.
 * New ids inserted anywhere are allowed (an agent may add a block).
 */
export function validateLessonEdit(before: Block[], after: Block[]): { ok: boolean; reason?: string } {
  const beforeIds = before.map((b) => b.id);
  const afterIds = new Set(after.map((b) => b.id));
  for (const id of beforeIds) {
    if (!afterIds.has(id)) return { ok: false, reason: `block ${id} was deleted` };
  }
  const beforeSet = new Set(beforeIds);
  const preservedOrder = after.map((b) => b.id).filter((id) => beforeSet.has(id));
  for (let i = 0; i < beforeIds.length; i++) {
    if (preservedOrder[i] !== beforeIds[i]) return { ok: false, reason: 'existing blocks were reordered' };
  }
  return { ok: true };
}

/** Whether the agent actually changed the blocks (drives the one-step Undo affordance). */
export function blocksChanged(before: Block[], after: Block[]): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}
