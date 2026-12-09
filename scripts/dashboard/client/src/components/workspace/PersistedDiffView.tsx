import type { ThreadDiff } from '../../lib/types/thread';
import DiffReview from './DiffReview';

export interface PersistedDiffViewProps {
  diff: ThreadDiff;
  /** Open a file in the editor (workspace base; the worktree is gone post-merge). */
  onOpenInEditor?: (path: string) => void;
}

/**
 * Read-only renderer for a thread's persisted `mergedDiff` (captured before the
 * worktree was deleted on merge/done). No inline comments, no review action bar
 * -- the thread is settled and the worktree is gone, so there is nothing to act
 * on. The file list and patch pane are the shared DiffReview, the same body the
 * live ThreadDiffView draws, so the two cannot drift apart again.
 */
export default function PersistedDiffView({ diff, onOpenInEditor }: PersistedDiffViewProps) {
  const files = diff.files ?? [];
  if (files.length === 0) {
    return (
      <div className="py-6 text-center text-cap text-fg-muted">No changes recorded.</div>
    );
  }
  return <DiffReview files={files} onOpenInEditor={onOpenInEditor} />;
}
