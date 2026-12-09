import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchRalphLoops, fetchRalphLoop, createRalphLoop, updateRalphLoop,
  deleteRalphLoop, startRalphLoop, stopRalphLoop, resetRalphLoop, duplicateRalphLoop,
  fetchRalphLoopOutput,
  fetchRalphLoopPrd, updateRalphLoopPrd, fetchRalphLoopProgress,
  fetchRalphLoopTemplates, fetchRalphLoopsGrouped,
  fetchRalphEvolveState, fetchRalphEvolve, updateRalphEvolve,
  fetchRalphSteering, updateRalphSteering,
} from '../lib/api';
import type { RalphLoop, RalphLoopGrouped, EvolveState, GoalState, RalphLoopDetail } from '../lib/types';
import { useDomainMutation } from './useDomainMutation';
import { useSSESnapshot, useSSEBackedQuery } from './useSSESnapshot';
import { STREAM_TOPICS, ralphLoopStateTopic } from '../lib/stream-topics';

// Shared keys for cache invalidation
const LOOPS_KEY = ['ralph-loops'] as const;
const LOOP_KEY = ['ralph-loop'] as const;
const LOOPS_GROUPED_KEY = ['ralph-loops-grouped'] as const;

// --- Query hooks ---

export function useRalphLoops() {
  return useSSEBackedQuery<RalphLoop[]>({
    queryKey: [...LOOPS_KEY],
    queryFn: fetchRalphLoops,
    topic: STREAM_TOPICS.ralphLoops,
  });
}

export function useRalphLoopsGrouped() {
  return useSSEBackedQuery<RalphLoopGrouped>({
    queryKey: [...LOOPS_GROUPED_KEY],
    queryFn: fetchRalphLoopsGrouped,
    topic: STREAM_TOPICS.ralphLoopsGrouped,
  });
}

export function useRalphLoop(id: string) {
  // Safety-net poll; live updates come via useRalphLoopLiveState -> /state/stream.
  return useQuery({ queryKey: [...LOOP_KEY, id], queryFn: () => fetchRalphLoop(id), enabled: !!id, refetchInterval: 60000 });
}

export function useRalphLoopPrd(id: string) {
  return useQuery({ queryKey: ['ralph-loop-prd', id], queryFn: () => fetchRalphLoopPrd(id), enabled: !!id, refetchInterval: 5000 });
}

export function useRalphLoopOutput(id: string, enabled: boolean) {
  // Baseline fetch only. Live updates come from useLogStream('/output/stream') in the UI.
  // 60s safety-net covers silent WS death.
  return useQuery({ queryKey: ['ralph-loop-output', id], queryFn: () => fetchRalphLoopOutput(id), enabled, refetchInterval: 60000 });
}

export function useRalphLoopProgress(id: string, enabled: boolean) {
  // Baseline fetch. Live updates come from useRalphLoopLiveState -> /state/stream.
  return useQuery({ queryKey: ['ralph-loop-progress', id], queryFn: () => fetchRalphLoopProgress(id), enabled, refetchInterval: 60000 });
}

export function useRalphLoopTemplates() {
  return useQuery({ queryKey: ['ralph-loop-templates'], queryFn: fetchRalphLoopTemplates });
}

// --- Evolve mode query hooks ---

export function useRalphEvolveState(id: string, enabled: boolean) {
  return useQuery({ queryKey: ['ralph-evolve-state', id], queryFn: () => fetchRalphEvolveState(id), enabled: !!id && enabled, refetchInterval: 60000 });
}

export function useRalphEvolve(id: string) {
  return useQuery({ queryKey: ['ralph-evolve', id], queryFn: () => fetchRalphEvolve(id), enabled: !!id, refetchInterval: 5000 });
}

export function useRalphSteering(id: string, enabled: boolean) {
  return useQuery({ queryKey: ['ralph-steering', id], queryFn: () => fetchRalphSteering(id), enabled: !!id && enabled, refetchInterval: 10000 });
}

// --- Live state SSE sync ---

interface LoopStateSnapshot {
  loop: RalphLoopDetail | null;
  evolve: EvolveState | null;
  goal: GoalState | null;
  progress: { content: string } | null;
}

/**
 * Subscribe to /state/stream for a loop. Whenever a snapshot arrives, write
 * each slice into the same React Query keys that useRalphLoopProgress /
 * useRalphEvolveState / useRalphLoop read. Components keep consuming those
 * hooks unchanged -- they just stop being polled.
 *
 * Call this once at the top of a loop detail page with enabled=true.
 */
export function useRalphLoopLiveState(id: string, enabled: boolean) {
  const qc = useQueryClient();
  const topic = enabled && id ? ralphLoopStateTopic(id) : null;
  const { data: snapshot, connected } = useSSESnapshot<LoopStateSnapshot>(topic);

  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.loop) qc.setQueryData([...LOOP_KEY, id], snapshot.loop);
    if (snapshot.evolve) qc.setQueryData(['ralph-evolve-state', id], snapshot.evolve);
    if (snapshot.goal) qc.setQueryData(['ralph-goal-state', id], snapshot.goal);
    if (snapshot.progress) qc.setQueryData(['ralph-loop-progress', id], snapshot.progress);
  }, [snapshot, id, qc]);

  return { connected };
}

// --- Mutation hooks ---

export function useCreateRalphLoop() {
  return useDomainMutation(createRalphLoop, {
    invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY],
    successMsg: 'Loop created',
    errorMsg: 'Failed to create loop',
  });
}

export function useUpdateRalphLoop() {
  return useDomainMutation(
    ({ id, data }: { id: string; data: Partial<RalphLoop> }) => updateRalphLoop(id, data),
    {
      invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY, LOOP_KEY],
      successMsg: 'Loop updated',
      errorMsg: 'Failed to update loop',
    },
  );
}

export function useDeleteRalphLoop() {
  return useDomainMutation(deleteRalphLoop, {
    invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY],
    successMsg: 'Loop deleted',
    errorMsg: 'Failed to delete loop',
  });
}

export function useStartRalphLoop() {
  return useDomainMutation(startRalphLoop, {
    invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY, LOOP_KEY],
    successMsg: 'Loop started',
    errorMsg: 'Failed to start loop',
  });
}

export function useStopRalphLoop() {
  return useDomainMutation(stopRalphLoop, {
    invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY, LOOP_KEY],
    successMsg: 'Loop stopped',
    errorMsg: 'Failed to stop loop',
    successType: 'info',
  });
}

export function useUpdateRalphLoopPrd() {
  const qc = useQueryClient();
  return useDomainMutation(
    ({ id, content }: { id: string; content: string }) => updateRalphLoopPrd(id, content),
    {
      invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY],
      successMsg: 'PRD saved',
      errorMsg: 'Failed to save PRD',
      onSuccess: (_data, variables) => {
        qc.invalidateQueries({ queryKey: ['ralph-loop-prd', variables.id] });
      },
    },
  );
}

export function useResetRalphLoop() {
  return useDomainMutation(resetRalphLoop, {
    invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY, LOOP_KEY],
    successMsg: 'Loop reset to idle',
    errorMsg: 'Failed to reset loop',
    successType: 'info',
  });
}

export function useDuplicateRalphLoop() {
  return useDomainMutation(
    ({ id, data }: { id: string; data: { name: string; directory: string; copyMode: 'content' | 'full' } }) =>
      duplicateRalphLoop(id, data),
    {
      invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY],
      successMsg: 'Loop duplicated',
      errorMsg: 'Failed to duplicate loop',
    },
  );
}

// --- Evolve mode mutation hooks ---

export function useUpdateRalphEvolve() {
  const qc = useQueryClient();
  return useDomainMutation(
    ({ id, content }: { id: string; content: string }) => updateRalphEvolve(id, content),
    {
      invalidate: [LOOPS_KEY, LOOPS_GROUPED_KEY],
      successMsg: 'Evolve definition saved',
      errorMsg: 'Failed to save evolve definition',
      onSuccess: (_data, variables) => {
        qc.invalidateQueries({ queryKey: ['ralph-evolve', variables.id] });
      },
    },
  );
}

export function useUpdateRalphSteering() {
  const qc = useQueryClient();
  return useDomainMutation(
    ({ id, content }: { id: string; content: string }) => updateRalphSteering(id, content),
    {
      invalidate: [],
      successMsg: 'Steering saved',
      errorMsg: 'Failed to save steering',
      onSuccess: (_data, variables) => {
        qc.invalidateQueries({ queryKey: ['ralph-steering', variables.id] });
      },
    },
  );
}
