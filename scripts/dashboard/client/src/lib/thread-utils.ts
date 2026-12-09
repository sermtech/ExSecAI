import type { ThreadStatus } from './types/thread';

/** Returns true when loopDirectory is equal to or nested under workspaceDirectory.
 *  Both paths are normalised (backslash -> forward-slash, lowercased) before comparison
 *  so Windows paths and mixed-case values are handled correctly. */
export function loopInWorkspace(loopDirectory: string, workspaceDirectory: string): boolean {
  const loopDir = loopDirectory.replace(/\\/g, '/').toLowerCase();
  const wsDir = workspaceDirectory.replace(/\\/g, '/').toLowerCase();
  return loopDir === wsDir || loopDir.startsWith(wsDir + '/');
}

/** Compact relative time from an ISO timestamp. */
export function relTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** Status -> dot color CSS var. */
export function dotVar(status: ThreadStatus): string {
  switch (status) {
    case 'running':
    case 'planning':
      return 'var(--status-info)';
    case 'awaiting_approval':
    case 'needs_review':
      return 'var(--status-warning)';
    case 'merged':
    case 'done':
      return 'var(--status-success)';
    case 'failed':
    case 'conflict':
      return 'var(--status-error)';
    default:
      return 'var(--status-neutral)';
  }
}
