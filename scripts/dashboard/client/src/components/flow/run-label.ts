import { statusWord } from './status-word';
import { runDuration } from '../../lib/run-duration';
import type { AutomationRunSummary } from '../../lib/types';

/**
 * A run as a person reads it (BUILD-20, BUILD-29): "Sep 26, 13:24 - 1m 12s - Complete",
 * with "Preview - " in front of a preview, because a preview's writes were captured
 * and that changes what its data means. Never the raw ISO stamp. ASCII only.
 */
export function runWhen(iso: string | null | undefined, seconds = false): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const two = (n: number) => String(n).padStart(2, '0');
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = `${two(d.getHours())}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ''}`;
  return `${day}, ${time}`;
}

export function runLabel(r: Pick<AutomationRunSummary, 'source' | 'startedAt' | 'updatedAt' | 'status'> & { endedAt?: string | null }): string {
  const parts = [
    r.source === 'preview' ? 'Preview' : null,
    runWhen(r.startedAt ?? r.updatedAt) ?? 'Unknown time',
    runDuration(r.startedAt, r.endedAt),
    statusWord(r.status),
  ];
  return parts.filter((p): p is string => p !== null).join(' - ');
}
