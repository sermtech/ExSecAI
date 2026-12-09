import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchEvents, fetchDailyCosts, fetchCostSummary, fetchStatus, fetchSchedule, fetchSchedulerStatus, startScheduler, stopScheduler, reloadScheduler, fetchActivities, fetchAnalytics } from '../lib/api';
import type { ScheduleEntry } from '../lib/types';
import { useSSEBackedQuery, useSSESnapshotToCache } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';

// localStorage cache for scheduler state to prevent flash on page load
const SCHEDULER_CACHE_KEY = 'secretary-scheduler-enabled';

function getCachedSchedulerEnabled(): boolean | null {
  try {
    const v = localStorage.getItem(SCHEDULER_CACHE_KEY);
    if (v === 'true') return true;
    if (v === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

function setCachedSchedulerEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SCHEDULER_CACHE_KEY, String(enabled));
  } catch { /* ignore quota errors */ }
}

export function useStatus() {
  return useQuery({ queryKey: ['status'], queryFn: fetchStatus, refetchInterval: 5000 });
}

export function useEvents(params?: Record<string, string>) {
  return useQuery({ queryKey: ['events', params], queryFn: () => fetchEvents(params), refetchInterval: 5000 });
}

export function useDailyCosts(days = 30) {
  return useQuery({ queryKey: ['dailyCosts', days], queryFn: () => fetchDailyCosts(days) });
}

export function useCostSummary() {
  return useQuery({ queryKey: ['costSummary'], queryFn: fetchCostSummary, refetchInterval: 5000 });
}

export function useSchedule() {
  return useSSEBackedQuery<ScheduleEntry[]>({
    queryKey: ['schedule'],
    queryFn: fetchSchedule,
    topic: STREAM_TOPICS.schedule,
  });
}

export function useSchedulerStatus() {
  const cached = getCachedSchedulerEnabled();
  useSSESnapshotToCache<{ enabled: boolean; jobs: unknown[] }>(
    ['schedulerStatus'],
    STREAM_TOPICS.schedulerStatus,
    (snap) => setCachedSchedulerEnabled(snap.enabled),
  );
  return useQuery({
    queryKey: ['schedulerStatus'],
    queryFn: async () => {
      const status = await fetchSchedulerStatus();
      setCachedSchedulerEnabled(status.enabled);
      return status;
    },
    refetchInterval: 60000,
    placeholderData: cached !== null ? { enabled: cached, jobs: [] } : undefined,
  });
}

const schedulerActions = {
  start: { fn: startScheduler, cache: true as const },
  stop: { fn: stopScheduler, cache: false as const },
  reload: { fn: reloadScheduler, cache: null },
} as const;

function useSchedulerControl(action: keyof typeof schedulerActions) {
  const qc = useQueryClient();
  const { fn, cache } = schedulerActions[action];
  return useMutation({
    mutationFn: () => fn(),
    onSuccess: () => {
      if (cache !== null) setCachedSchedulerEnabled(cache);
      qc.invalidateQueries({ queryKey: ['schedulerStatus'] });
      qc.invalidateQueries({ queryKey: ['schedule'] });
    },
  });
}

export function useStartScheduler() { return useSchedulerControl('start'); }
export function useStopScheduler() { return useSchedulerControl('stop'); }
export function useReloadScheduler() { return useSchedulerControl('reload'); }

export function useActivities(limit = 20) {
  return useQuery({ queryKey: ['activities', limit], queryFn: () => fetchActivities(limit), refetchInterval: 10000 });
}

export function useAnalytics(days = 30) {
  return useQuery({ queryKey: ['analytics', days], queryFn: () => fetchAnalytics(days), refetchInterval: 10000 });
}
