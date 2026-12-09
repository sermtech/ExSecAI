import { useState } from 'react';
import { GitMerge, Copy, TriangleAlert } from 'lucide-react';
import { useThreadCommands } from '../../hooks/useThreads';
import { useToast } from '../../hooks/useToast';
import { openInEditor } from '../../lib/api/threads';
import type { Thread, ThreadDiff, ThreadDiffFile } from '../../lib/types/thread';
import DiffReview from './DiffReview';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Icon } from '../ui/Icon';

type Commands = ReturnType<typeof useThreadCommands>;

interface ThreadDiffViewProps {
  wsId: string;
  thread: Thread;
  commands: Commands;
  diff: ThreadDiff | undefined;
  isError: boolean;
  error: unknown;
  onCommentSent: () => void;
}

/**
 * The bottom review action bar, status-dependent. Calm (2026-10-27): ONE
 * accent-filled control -- the action that settles the thread (Mark done,
 * Approve and merge, Merge again) -- on the right; everything else is neutral.
 * Stop thread is a neutral button, red only in its own consequence.
 */
function ReviewActionBar({
  thread, commands,
}: {
  thread: Thread; commands: Commands;
}) {
  const { showToast } = useToast();
  const [showFeedback, setShowFeedback] = useState(false);
  const [feedback, setFeedback] = useState('');

  function submitFeedback() {
    const fb = feedback.trim();
    if (!fb) return;
    commands.requestChanges.mutate(
      { threadId: thread.id, feedback: fb },
      { onSuccess: () => { setFeedback(''); setShowFeedback(false); } },
    );
  }

  function copyWorktreePath() {
    if (!thread.worktree) return;
    navigator.clipboard.writeText(thread.worktree)
      .then(() => showToast('success', 'Worktree path copied'))
      .catch(() => showToast('error', 'Copy failed'));
  }

  const BAR = 'shrink-0 flex flex-col gap-2 border-t border-line bg-surface px-4 py-3';

  const feedbackRow = showFeedback && (
    <div className="flex items-center gap-2 w-full">
      <Input
        type="text"
        autoFocus
        value={feedback}
        onChange={e => setFeedback(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); submitFeedback(); }
          if (e.key === 'Escape') { e.preventDefault(); setShowFeedback(false); }
        }}
        aria-label="Feedback for requested changes"
        placeholder="What should the agent change?"
        className="flex-1 min-w-0"
      />
      <Button variant="ghost" onClick={() => setShowFeedback(false)}>Cancel</Button>
      <Button variant="primary" onClick={submitFeedback} disabled={commands.requestChanges.isPending || !feedback.trim()}>
        Send
      </Button>
    </div>
  );

  if (thread.status === 'needs_review' && thread.mode === 'worktree') {
    return (
      <div className={BAR}>
        {feedbackRow || (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={() => setShowFeedback(true)}>Request changes</Button>
            <Button variant="ghost" icon={Copy} onClick={copyWorktreePath}>Copy worktree path</Button>
            <Button
              variant="primary"
              icon={GitMerge}
              className="ml-auto"
              disabled={commands.merge.isPending}
              onClick={() => commands.merge.mutate(thread.id)}
            >
              Approve and merge to {thread.baseBranch || 'base'}
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (thread.status === 'needs_review' && thread.mode === 'local') {
    return (
      <div className={BAR}>
        {feedbackRow || (
          <div className="flex items-center gap-2">
            <Button variant="ghost" className="max-lg:flex-1" onClick={() => setShowFeedback(true)}>Request changes</Button>
            <Button
              variant="primary"
              className="ml-auto max-lg:flex-1"
              disabled={commands.markDone.isPending}
              onClick={() => commands.markDone.mutate(thread.id)}
            >
              Mark done
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (thread.status === 'conflict') {
    return (
      <div className={BAR}>
        <div className="flex items-start gap-2 text-cap text-err">
          <Icon icon={TriangleAlert} size="sm" className="shrink-0 mt-px" />
          Merge conflict. Resolve in the workspace, then merge again - or stop the thread.
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => commands.stop.mutate(thread.id)}>Stop thread</Button>
          <Button
            variant="primary"
            className="ml-auto"
            disabled={commands.merge.isPending}
            onClick={() => commands.merge.mutate(thread.id)}
          >
            Merge again
          </Button>
        </div>
      </div>
    );
  }

  if (thread.status === 'merged' || thread.status === 'done') {
    return (
      <div className="shrink-0 border-t border-line px-4 py-3 text-cap text-fg-muted">
        Reviewed - {thread.status}
      </div>
    );
  }

  // running (or any other state): no action bar - the diff is a live preview.
  return null;
}

export default function ThreadDiffView({
  wsId, thread, commands, diff, isError, error, onCommentSent,
}: ThreadDiffViewProps) {
  const { showToast } = useToast();
  const files: ThreadDiffFile[] = diff?.files ?? [];
  // While a comment box is open the review bar steps aside: on a phone it sat
  // over the box's Cancel and Send (CODE-06).
  const [commenting, setCommenting] = useState(false);

  // Open-in-editor base: the worktree when thread.mode === 'worktree',
  // otherwise the workspace.
  const editorBase = thread.mode === 'worktree' ? 'worktree' : 'workspace';

  function handleOpenInEditor(filePath: string) {
    openInEditor(wsId, {
      path: filePath,
      base: editorBase,
      ...(editorBase === 'worktree' ? { threadId: thread.id } : {}),
    }).catch((err: Error) => {
      showToast('error', `Open in editor failed: ${err.message}`);
    });
  }

  if (isError) {
    const msg = (error as Error)?.message || 'Failed to load diff';
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center px-6 text-center">
        <div className="text-cap text-err">{msg}</div>
      </div>
    );
  }

  if (files.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <div className="text-cap text-fg-muted">No changes yet.</div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <DiffReview
        files={files}
        onOpenInEditor={handleOpenInEditor}
        comments={{
          pending: commands.comment.isPending,
          agent: thread.agent,
          onOpenChange: setCommenting,
          // `line` is the FILE line the gutter shows; the server puts it in the
          // agent prompt verbatim ([Inline diff comment on path:line]).
          onSubmit: (path, line, side, body, done) => {
            commands.comment.mutate(
              { threadId: thread.id, path, line, side, body },
              {
                onSuccess: () => {
                  done();
                  // A comment is steering: nothing on this pane changes when it
                  // lands, so say it did (CODE-03). The reply shows under Conversation.
                  showToast('success', `Comment sent to ${thread.agent || 'the agent'}. Its reply appears under Conversation.`);
                  onCommentSent();
                },
              },
            );
          },
        }}
      />
      {!commenting && <ReviewActionBar thread={thread} commands={commands} />}
    </div>
  );
}
