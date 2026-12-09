import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTasks } from './useTasks';
import { useRalphLoops } from './useRalphLoops';
import { useLastLogLine } from './useLastLogLine';
import { useTaskStream } from './useTaskStream';
import { fetchHeartbeatStatus } from '../lib/api';
import { getDisplayName } from '../lib/format';
import type { TaskSummary, RalphLoop, HeartbeatStatus } from '../lib/types';

export interface HudData {
  runningTasks: TaskSummary[];
  activeRalphLoops: RalphLoop[];
  heartbeat: HeartbeatStatus | undefined;
  lastLogLine: string | null;
  factoryStatus: string | null;
}

function logStreamUrl(task: TaskSummary | undefined): string | null {
  if (!task) return null;
  const name = task.name;
  return name.includes('/')
    ? `/api/logs/stream/task/by-name/${name}`
    : `/api/logs/stream/task/${encodeURIComponent(name)}`;
}

export function useHudData(): HudData {
  const { data: tasks } = useTasks();
  const { data: ralphLoops } = useRalphLoops();
  const { data: heartbeat } = useQuery({
    queryKey: ['heartbeat-status'],
    queryFn: fetchHeartbeatStatus,
    refetchInterval: 60000,
  });

  const runningTasks = useMemo(
    () => (tasks ?? []).filter((t: TaskSummary) => t.status === 'In Progress'),
    [tasks],
  );

  const activeRalphLoops = useMemo(
    () => (ralphLoops ?? []).filter((l: RalphLoop) => l.status === 'running'),
    [ralphLoops],
  );

  // Stream logs from the first running task (if any)
  const firstRunning = runningTasks[0];
  const streamUrl = logStreamUrl(firstRunning);
  const lastLogLine = useLastLogLine(streamUrl);

  // Subscribe to trace events from first running task for factory pipeline status
  const firstRunningName = firstRunning?.name ?? null;
  const { events: hudTraceEvents } = useTaskStream(firstRunningName);

  const factoryStatus = useMemo(() => {
    if (hudTraceEvents.length === 0) return null;
    const factoryEvents = hudTraceEvents.filter(e => e.type.startsWith('factory_'));
    if (factoryEvents.length === 0) return null;
    const latest = factoryEvents[factoryEvents.length - 1];
    const taskLabel = firstRunningName ? getDisplayName(firstRunningName) || 'Task' : 'Task';
    switch (latest.type) {
      case 'factory_multiagent_start': return `${taskLabel}: Multi-agent analysis running...`;
      case 'factory_multiagent_complete': return latest.error
        ? `${taskLabel}: Multi-agent failed`
        : `${taskLabel}: Multi-agent done (${latest.agents} agents)`;
      case 'factory_planning_start': return `${taskLabel}: Planning...`;
      case 'factory_planning_complete': return latest.error
        ? `${taskLabel}: Planning failed`
        : `${taskLabel}: Plan ready (${latest.phases} phases)`;
      case 'factory_decompose': return `${taskLabel}: Decomposed into ${latest.childTasks} tasks`;
      case 'factory_context_injected': return `${taskLabel}: Context injected`;
      case 'factory_steering_injected': return `${taskLabel}: Steering applied`;
      case 'factory_skill_extraction_start': return `${taskLabel}: Extracting skills...`;
      case 'factory_skill_extraction_complete': return `${taskLabel}: Skills extracted`;
      default: return null;
    }
  }, [hudTraceEvents, firstRunningName]);

  return { runningTasks, activeRalphLoops, heartbeat, lastLogLine, factoryStatus };
}
