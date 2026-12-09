import type { WorkspaceActivity } from '../../hooks/useWorkspaceActivity';

/**
 * "Something is working in here" for one workspace card.
 *
 * Renders NOTHING when idle, deliberately. A grid of workspaces is mostly quiet,
 * and a row of grey "idle" chips is noise that trains the eye to skip the very
 * spot the live badge appears in. Same posture as CaptureRecIndicator, which
 * returns null when nothing is recording.
 *
 * The label names what is working rather than saying "busy", because the two
 * cases want different reactions from the reader: a chat turn will finish on its
 * own, a merge is touching the working tree right now.
 */
export default function WorkspaceActivityBadge({ activity }: { activity?: WorkspaceActivity }) {
  if (!activity) return null;
  const { agent, threads, merging } = activity;
  if (!agent && !merging && threads === 0) return null;

  // Merging outranks the rest: it is the one that is mutating the working tree.
  const parts: string[] = [];
  if (merging) parts.push('merging');
  if (agent) parts.push('agent');
  if (threads > 0) parts.push(`${threads} thread${threads === 1 ? '' : 's'}`);
  const label = parts.join(' + ');

  return (
    <span
      role="status"
      aria-live="polite"
      title={`Working now: ${label}`}
      className="flex items-center gap-1.5 min-w-0 max-w-[45%] text-mini font-medium shrink text-accent"
    >
      <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
}
