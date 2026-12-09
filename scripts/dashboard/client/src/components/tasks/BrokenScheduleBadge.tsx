import { CircleAlert } from 'lucide-react';
import { Icon } from '../ui/Icon';

/**
 * "Broken schedule": the scheduler could not parse this task's `Schedule:` line,
 * so the task never fires (TASKS-24). Icon + word, error colour; the parse error
 * is the tooltip. ONE definition for every surface that flags it -- the task
 * table, the phone row, the task page and the Schedule list -- fed by
 * `hooks/useTasks.ts#useBrokenSchedules` (or the Schedule page's own join).
 */
export function BrokenScheduleBadge({ parseError, className = '' }: { parseError: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap text-cap text-err ${className}`} title={parseError}>
      <Icon icon={CircleAlert} size="xs" className="shrink-0" />Broken schedule
    </span>
  );
}
