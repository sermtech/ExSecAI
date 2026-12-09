import { Loader2, Radio } from 'lucide-react';

import { StopPreviewButton } from './PreviewForm';
import { progressOf } from '../../lib/run-overlay';
import type { FollowMode } from '../../lib/run-follow';
import type { AutomationRunSnapshot } from '../../lib/types';

/**
 * The strip above the canvas while a run is on it.
 *
 * FOLLOWING (a preview he started, or a live run he accepted): "Following <run> -
 * running 4 of 9 - Stop | Pin to this run". Stop exists for a PREVIEW only; a live
 * run belongs to the scheduler. Pinning stops following and shows that run as a
 * recorded one.
 *
 * PROMPT (a live run fired while he was looking): an offer, never a takeover.
 */
export default function RunFollowBanner({ mode, snapshot, automationName, onFollow, onDismiss, onPin }: {
  mode: FollowMode;
  snapshot: AutomationRunSnapshot | null;
  automationName: string;
  onFollow: () => void;
  onDismiss: () => void;
  onPin: (runId: string) => void;
}) {
  if (mode === 'none' || !snapshot || snapshot.runId === null) return null;
  const runId = snapshot.runId;
  const running = snapshot.status === 'running';
  const { settled, total } = progressOf(snapshot);
  const button = 'rounded-md border border-line px-2 py-0.5 text-mini text-fg-2 hover:border-line-strong hover:text-fg';

  if (mode === 'prompt') {
    return (
      <div role="status" data-testid="run-follow-banner" className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 shadow-md text-mini text-fg-2">
        <Radio className="h-3.5 w-3.5 text-info" />
        <span className="min-w-0 flex-1 truncate">A live run is in progress ({settled} of {total} steps done).</span>
        <button type="button" onClick={onFollow} className={`${button} font-semibold text-fg`}>Follow</button>
        <button type="button" onClick={onDismiss} className={button}>Not now</button>
      </div>
    );
  }

  return (
    <div role="status" data-testid="run-follow-banner" className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 shadow-md text-mini text-fg-2">
      {running && <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin text-info" />}
      <span className="min-w-0 flex-1 truncate">
        {running ? 'Following' : 'Finished:'} <span className="font-mono text-fg">{runId}</span>
        {running ? ` - running ${settled} of ${total}` : ` - ${snapshot.status ?? 'done'}`}
      </span>
      {running && snapshot.source === 'preview' && <StopPreviewButton automationName={automationName} />}
      <button type="button" onClick={() => onPin(runId)} className={button} title="Stop following and keep this run on the canvas">Pin to this run</button>
    </div>
  );
}
