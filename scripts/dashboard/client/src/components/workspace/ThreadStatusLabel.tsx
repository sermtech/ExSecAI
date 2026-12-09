import { Icon } from '../ui/Icon';
import { threadStatusMeta } from './thread-status';

/**
 * A thread's status as an icon plus a word in its status tone (calm redesign
 * 2026-10-27; state is never colour alone). Only a RUNNING thread pulses --
 * the one live thing on a row.
 */
export default function ThreadStatusLabel({ status, className = '' }: { status: string | undefined; className?: string }) {
  const meta = threadStatusMeta(status);
  return (
    <span className={`inline-flex items-center gap-1 shrink-0 text-cap font-medium ${meta.tone} ${className}`}>
      <Icon icon={meta.icon} size="xs" className={status === 'running' ? 'animate-pulse' : ''} />
      {meta.label}
    </span>
  );
}
