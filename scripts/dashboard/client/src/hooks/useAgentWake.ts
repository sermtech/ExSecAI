import { useQuery } from '@tanstack/react-query';
import { fetchWakeState, changeAgentWake, fetchRunNowState, runAgentNow } from '../lib/api';
import type { WakeAgentState } from '../lib/types';
import { useDomainMutation } from './useDomainMutation';

const WAKE_KEY = ['agent-wake-state'] as const;

/** Every agent that has wake-ups, with its state. An on-demand read: a click refetches it. */
export function useWakeState() {
  return useQuery({ queryKey: WAKE_KEY, queryFn: fetchWakeState });
}

const RUN_NOW_KEY = ['agent-run-now-state'] as const;
/** How often the Run now state is re-read WHILE a run is queued or running; otherwise it is read once. */
export const RUN_NOW_POLL_MS = 5000;

/** Every agent's "Run now" task. Polled only while one is queued or running, so the menu and card show it end. */
export function useRunNowState() {
  return useQuery({
    queryKey: RUN_NOW_KEY,
    queryFn: fetchRunNowState,
    refetchInterval: (query) => (query.state.data?.some((r) => r.active) ? RUN_NOW_POLL_MS : false),
  });
}

/** Start ONE wake run of an agent now. The caller confirms first: it is a model call. */
export function useRunAgentNow() {
  return useDomainMutation((slug: string) => runAgentNow(slug), {
    invalidate: [RUN_NOW_KEY],
    successMsg: 'Running now. The result will arrive in chat.',
    successType: 'info',
    errorMsg: 'Could not run the agent now',
  });
}

/** What pressing an agent's button does: Pause while it is running, Play when it is paused or partly paused. */
export const wakeActionFor = (state: WakeAgentState['state']): 'pause' | 'play' => (state === 'running' ? 'pause' : 'play');

/** Pause or play one agent (`slug`) or all of them (no slug). Reports the tasks left alone because they are running now. */
export function useWakeChange() {
  return useDomainMutation(
    (input: { slug?: string; action: 'pause' | 'play' }) => changeAgentWake(input),
    {
      invalidate: [WAKE_KEY],
      successMsg: (r) => (r.skipped.length
        ? `Done. Left alone because they are running now: ${r.skipped.map(s => s.name).join(', ')}`
        : 'Done'),
      errorMsg: 'Could not change the wake-ups',
    },
  );
}
