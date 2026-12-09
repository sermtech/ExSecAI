import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { updateTask as apiUpdateTask } from '../../lib/api';
import type { Task, AgentSummary } from '../../lib/types';
import { DropdownMenu } from '../DropdownMenu';
import { Icon } from '../ui/Icon';
import { MENU_ROW } from '../ui/OverflowMenu';
import { StatusMark, PriorityText } from '../tasks/TaskStatus';
import { BrokenScheduleBadge } from '../tasks/BrokenScheduleBadge';

/**
 * The task's metadata as a quiet key/value list (prototype "Details" side
 * panel, calm redesign 2026-10-27): beside the work on desktop, below it on a
 * phone. Replaces the row of tinted badges the header used to carry; every
 * value it showed is here (schedule, agent + assign, role, eval, multi-agent
 * pattern, skills, context) plus the file name and the Model: line.
 */
export default function TaskDetailsPanel({ task, agents, onAgentUpdate, brokenSchedule, children }: {
  task: Task;
  agents: AgentSummary[];
  /** The scheduler's parse error when the `Schedule:` line is broken (TASKS-24). */
  brokenSchedule?: string;
  onAgentUpdate: () => void;
  /** Extra links below the list (e.g. Open in Windows Explorer). */
  children?: ReactNode;
}) {
  const model = task.content?.match(/^Model:\s*(.+)$/m)?.[1]?.trim();
  const skills = (task.skills || '').split(',').map(s => s.trim()).filter(Boolean);
  const rows: Array<[string, ReactNode]> = [
    ['Status', <StatusMark status={task.status} />],
    ['Project', task.project || 'General'],
    ['Priority', <PriorityText priority={task.priority} />],
    ['Agent', <AgentSelector taskName={task.name} currentAgent={task.agent} agents={agents} onUpdate={onAgentUpdate} />],
    ['Schedule', brokenSchedule
      ? (
        <span className="flex flex-col items-start gap-0.5">
          <span className="font-mono break-words">{task.schedule || '--'}</span>
          <BrokenScheduleBadge parseError={brokenSchedule} />
          <span className="text-cap text-fg-muted">Fix the Schedule: line in Instructions.</span>
        </span>
      )
      : <span className="font-mono">{task.schedule || '--'}</span>],
    ['Model', model ? <span className="font-mono break-all">{model}</span> : <span className="text-fg-2">Default <span className="text-fg-muted">(global)</span></span>],
    ['Context', task.context ? <span className="font-mono">{task.context}</span> : <span className="text-fg-muted">Default</span>],
  ];
  if (task.role) rows.push(['Role', task.role]);
  if (task.evaluationStatus) {
    const tone = task.evaluationStatus === 'passed' ? 'text-ok' : task.evaluationStatus === 'failed' ? 'text-err' : 'text-fg-2';
    rows.push(['Eval', <span className={tone}>{task.evaluationStatus}</span>]);
  }
  if (task.multiAgent) rows.push(['Pattern', task.collaborationPattern || 'Multi-Agent']);
  if (skills.length > 0) rows.push(['Skills', <span className="font-mono text-fg-2 break-words">{skills.join(', ')}</span>]);
  rows.push(['File', <span className="font-mono text-fg-2 block truncate" title={task.name}>{task.name}</span>]);

  return (
    <section aria-labelledby="task-details-heading" className="space-y-3">
      <h2 id="task-details-heading" className="text-body font-semibold text-fg">Details</h2>
      <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-body">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-fg-muted">{k}</dt>
            <dd className="min-w-0 text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      {children && <div className="pt-3 border-t border-line space-y-1">{children}</div>}
    </section>
  );
}

/** The agent value doubles as the "assign agent" menu (B-024). */
export function AgentSelector({ taskName, currentAgent, agents, onUpdate }: { taskName: string; currentAgent?: string; agents: AgentSummary[]; onUpdate: () => void }) {
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);

  const handleSelectAgent = async (agentName: string) => {
    setLoading(true);
    try {
      await apiUpdateTask(taskName, { agent: agentName });
      queryClient.invalidateQueries({ queryKey: ['task', taskName] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      onUpdate();
    } finally {
      setLoading(false);
    }
  };

  // No background on the trigger, so on a finger it grows to 44px tall without
  // the text growing (ui/AGENTS.md, G5 mechanism 1).
  return (
    <DropdownMenu
      title="Assign agent"
      panelClassName="w-56"
      trigger={
        <button
          type="button"
          aria-label={`Assign agent: ${currentAgent || 'none'}`}
          className="inline-flex items-center gap-1 max-w-full min-h-6 coarse:min-h-11 font-mono text-fg hover:underline underline-offset-2 active:opacity-70"
        >
          <span className="truncate">{currentAgent || 'Assign agent'}</span>
          <Icon icon={ChevronDown} size="xs" className="text-fg-muted" />
        </button>
      }
    >
      {close => (
        <div className="max-h-56 overflow-y-auto">
          {agents && agents.length > 0 ? (
            agents.map(agent => (
              <button
                key={agent.name}
                type="button"
                onClick={() => { void handleSelectAgent(agent.name).finally(close); }}
                disabled={loading}
                className={`${MENU_ROW} flex-col items-start justify-center py-1.5 ${currentAgent === agent.name ? 'bg-surface-2' : ''}`}
              >
                <div className="font-medium text-fg-2">{agent.name}</div>
                <div className="text-mini text-fg-muted line-clamp-1">{agent.role}</div>
              </button>
            ))
          ) : (
            <div className="px-3 py-2 text-body text-fg-muted">No agents available</div>
          )}
        </div>
      )}
    </DropdownMenu>
  );
}
