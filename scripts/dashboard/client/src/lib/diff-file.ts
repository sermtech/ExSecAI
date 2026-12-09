import type { ThreadDiff, ThreadDiffFile } from './types/thread';
import { formatSize } from '../components/files/file-utils';

/**
 * What a diff pane says for a file that has no patch to show. An untracked
 * file's contents are never read by the server, so there is no line count to
 * quote; a documents-workspace file was only named by a write/edit tool.
 */
export function noPatchNote(file: ThreadDiffFile): string {
  if (file.status === 'untracked') {
    return `New file${typeof file.size === 'number' ? ` (${formatSize(file.size)})` : ''} - content not shown`;
  }
  if (file.status === 'touched') {
    return "Written by the agent's write/edit tool in its last response - no diff is kept for a documents workspace";
  }
  return `New untracked file (+${file.added ?? 0} lines) - content not shown`;
}

/** How many untracked files the server left out of `files` (its list is capped). */
export function untrackedOmitted(diff: ThreadDiff): number {
  if (!diff.truncated || typeof diff.untrackedTotal !== 'number') return 0;
  const listed = diff.files.filter((f) => f.status === 'untracked').length;
  return Math.max(0, diff.untrackedTotal - listed);
}
