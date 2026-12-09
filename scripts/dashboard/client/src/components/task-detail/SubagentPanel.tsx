import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { StatusMark } from '../tasks/TaskStatus';
import { IconButton } from '../ui/IconButton';
import type { TraceEvent } from '../../lib/types';
import { killSubagent } from '../../lib/api/tasks';

interface SubagentState {
  id: string;
  goal: string;
  maxSteps: number;
  status: 'running' | 'completed' | 'failed';
  spawnedAt: string;
  step: number;
  lastTool?: string;
  cost?: number;
  tokens?: number;
  error?: string;
}

function deriveSubagentStates(events: TraceEvent[]): SubagentState[] {
  const map = new Map<string, SubagentState>();

  for (const evt of events) {
    if (!evt.subagentId) continue;
    const id = evt.subagentId;

    if (evt.type === 'subtask_spawn') {
      map.set(id, {
        id,
        goal: evt.goal || '',
        maxSteps: evt.maxSteps || 0,
        status: 'running',
        spawnedAt: evt.ts,
        step: 0,
      });
    }

    const state = map.get(id);
    if (!state) continue;

    if (evt.type === 'subtask_activity') {
      if (evt.step != null) state.step = evt.step;
      if (evt.event === 'tool_call' && evt.tool) state.lastTool = evt.tool;
    }

    if (evt.type === 'subtask_complete') {
      state.status = 'completed';
      state.cost = evt.cost;
      state.tokens = evt.tokens;
    }

    if (evt.type === 'subtask_error') {
      state.status = 'failed';
      state.error = evt.error;
    }
  }

  return Array.from(map.values());
}

function formatElapsed(isoStart: string): string {
  const ms = Date.now() - new Date(isoStart).getTime();
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remainSec = sec % 60;
  return `${min}m ${remainSec}s`;
}

interface SubagentPanelProps {
  traceEvents: TraceEvent[];
}

export default function SubagentPanel({ traceEvents }: SubagentPanelProps) {
  const [killingId, setKillingId] = useState<string | null>(null);

  const subagentEvents = useMemo(
    () => traceEvents.filter(e =>
      e.type === 'subtask_spawn' || e.type === 'subtask_complete' ||
      e.type === 'subtask_error' || e.type === 'subtask_activity'
    ),
    [traceEvents]
  );

  const states = useMemo(() => deriveSubagentStates(subagentEvents), [subagentEvents]);

  if (states.length === 0) return null;

  const running = states.filter(s => s.status === 'running').length;
  const completed = states.filter(s => s.status === 'completed').length;
  const failed = states.filter(s => s.status === 'failed').length;

  const handleKill = async (runId: string) => {
    setKillingId(runId);
    try {
      await killSubagent(runId);
    } catch (err) {
      console.error('Failed to kill subagent:', err);
    } finally {
      setKillingId(null);
    }
  };

  // Icon + word in the status colour (calm redesign); no tinted pill.
  const statusBadge = (status: SubagentState['status']) => (
    <StatusMark status={status === 'running' ? 'In Progress' : status === 'completed' ? 'Completed' : 'Failed'} size="xs" />
  );

  return (
    <div className="mb-4 border border-line rounded-lg overflow-hidden">
      {/* Summary bar */}
      <div className="flex items-center gap-3 px-3 py-2 border-b border-line">
        <span className="text-body font-semibold text-fg">Subagents</span>
        <span className="text-mini text-fg-muted">
          {states.length} total
          {running > 0 && <span className="text-accent ml-1">({running} running)</span>}
          {completed > 0 && <span className="text-ok ml-1">({completed} done)</span>}
          {failed > 0 && <span className="text-err ml-1">({failed} failed)</span>}
        </span>
      </div>

      {/* Per-subagent rows */}
      <div className="divide-y divide-line">
        {states.map(sa => (
          <div key={sa.id} className="px-3 py-2 flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                {statusBadge(sa.status)}
                <span className="text-cap font-mono text-fg-muted">
                  Step {sa.step}/{sa.maxSteps}
                </span>
                <span className="text-mini text-fg-muted">
                  {formatElapsed(sa.spawnedAt)}
                </span>
                {sa.cost != null && (
                  <span className="text-mini font-mono tabular-nums text-fg-2">${sa.cost.toFixed(4)}</span>
                )}
              </div>
              <div className="text-cap text-fg-2 truncate" title={sa.goal}>
                {sa.goal.length > 80 ? sa.goal.slice(0, 80) + '...' : sa.goal}
              </div>
              {sa.lastTool && sa.status === 'running' && (
                <div className="text-mini text-fg-muted mt-0.5">Last tool: {sa.lastTool}</div>
              )}
              {sa.error && (
                <div className="text-mini text-err mt-0.5 truncate" title={sa.error}>{sa.error}</div>
              )}
            </div>
            {sa.status === 'running' && (
              <IconButton
                icon={X}
                label="Kill subagent"
                size="sm"
                onClick={() => handleKill(sa.id)}
                disabled={killingId === sa.id}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
