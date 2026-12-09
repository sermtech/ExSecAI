import { GitBranch } from 'lucide-react';
import type { SpawnedTask } from '../../../hooks/useWorkspaceAgentSocket';
import { Icon } from '../../ui/Icon';
import ThreadStatusLabel from '../ThreadStatusLabel';

/**
 * Read-only chip for a coding thread spawned via run_as_task, shown until the
 * live thread appears in the thread poll and the chip upgrades to an
 * AgentTaskCard row. Shows the title (or prompt) and current status as an icon
 * plus a word (calm redesign 2026-10-27).
 */
export interface SpawnedTaskChipProps {
  task: SpawnedTask;
}

export default function SpawnedTaskChip({ task }: SpawnedTaskChipProps) {
  const label =
    task.title ||
    (typeof task.prompt === 'string' ? task.prompt : '') ||
    task.id;

  return (
    <div className="flex items-center gap-2 min-h-9 px-3 rounded-lg border border-line bg-surface text-cap">
      <Icon icon={GitBranch} size="xs" className="shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1 truncate text-fg" title={label}>{label}</span>
      <ThreadStatusLabel status={task.status || 'queued'} />
    </div>
  );
}
