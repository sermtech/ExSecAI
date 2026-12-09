import { useMemo } from 'react';
import { collectNeedsYou, fromQuery, sourceState, type SectionState } from './home-model';
import { useAllWorkspaceThreads } from './useAllWorkspaceThreads';
import { useTasks } from '../../hooks/useTasks';
import { useAutomations } from '../../hooks/useAutomations';

/**
 * How many tasks, workspace threads and automations need the owner: the count of
 * `home-model.ts#collectNeedsYou` over the same hooks as the bench, with the state of the
 * sources it reads (a count whose data has not arrived is not a zero). The one place Home's
 * "Needs you" and the chat panel's line get their number.
 */
export function useNeedsYou(): { count: number; state: SectionState } {
  const tasksQ = useTasks();
  const automationsQ = useAutomations();
  const threadsQ = useAllWorkspaceThreads();
  const { threads } = threadsQ;
  const threadsSrc = { loaded: !threadsQ.isLoading && !threadsQ.isError, failed: Boolean(threadsQ.isError) };
  const state = sourceState(fromQuery(tasksQ), fromQuery(automationsQ), threadsSrc);
  const count = useMemo(
    () => collectNeedsYou({ tasks: tasksQ.data ?? [], threads, automations: automationsQ.data ?? [] }).length,
    [tasksQ.data, threads, automationsQ.data],
  );
  return { count, state };
}
