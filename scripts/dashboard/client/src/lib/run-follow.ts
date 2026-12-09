/**
 * Should the canvas follow the run the `automation-run:<name>` topic reports?
 *
 * Decided 2026-09-29 (docs/plans/2026-09-29-automation-canvas-n8n-pass.md, section 5):
 * a PREVIEW is something the owner started himself, so the canvas follows it with
 * no question asked; a LIVE run fires from the scheduler or a trigger while he may
 * be reading something else, so it only OFFERS to be followed.
 *
 * Pure, so the rules are tested without a canvas or a stream.
 */
import type { AutomationRunSnapshot } from './types';

export type FollowMode = 'following' | 'prompt' | 'none';

/**
 * A `running` record whose stamp is older than this is a run that died without
 * settling (the executor writes the record on every node), not a run in progress.
 * Following it would show a spinner forever on every visit.
 */
export const STALE_RUN_MS = 15 * 60 * 1000;

export interface FollowInput {
  snapshot: AutomationRunSnapshot | null | undefined;
  /** A live run the owner chose to follow from the prompt. */
  followed: string | null;
  /** The run he stopped following or picked past; never offered again. */
  dismissed: string | null;
  /** The run he explicitly chose in the toolbar; it is shown as a recorded run instead. */
  chosen: string | null;
  now: number;
}

export function decideFollow({ snapshot, followed, dismissed, chosen, now }: FollowInput): FollowMode {
  const id = snapshot?.runId ?? null;
  if (!snapshot || id === null) return 'none';
  if (id === dismissed || id === chosen) return 'none';
  if (id === followed) return 'following';
  if (snapshot.status !== 'running') return 'none';
  const stamp = Date.parse(snapshot.updatedAt ?? snapshot.startedAt ?? '');
  if (!Number.isFinite(stamp) || now - stamp > STALE_RUN_MS) return 'none';
  return snapshot.source === 'preview' ? 'following' : 'prompt';
}
