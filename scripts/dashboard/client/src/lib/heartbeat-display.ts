import type { HeartbeatStatus } from './types';

/**
 * How the header words the heartbeat's next run: 'paused', 'overdue', 'in 12m',
 * or null when there is nothing to say. One place, so a countdown is never
 * printed negative and a paused task is never called overdue.
 */
export function heartbeatNextLabel(hb: Pick<HeartbeatStatus, 'status' | 'minutesUntilNext'>): string | null {
  if (hb.status === 'paused') return 'paused';
  const m = hb.minutesUntilNext;
  if (m == null) return null;
  return m > 0 ? `in ${Math.round(m)}m` : 'overdue';
}
