import { useMemo } from 'react';
import { useTasks } from './useTasks';
import { sortTaskSummaries, getTaskLink } from '../lib/format';

export interface TaskNavigation {
  prevLink: string | null;
  nextLink: string | null;
  position: number;
  total: number;
}

const EMPTY: TaskNavigation = { prevLink: null, nextLink: null, position: 0, total: 0 };

/**
 * Derive prev/next task navigation within a project, using the same
 * sort order persisted by TasksPage in localStorage.
 */
export function useTaskNavigation(taskName: string | undefined, project: string | undefined): TaskNavigation {
  const { data: tasks } = useTasks(project);

  // Read sort settings outside useMemo so they are fresh each render
  const sortKey = localStorage.getItem('tasks.sortKey') || 'name';
  const sortAsc = localStorage.getItem('tasks.sortAsc') !== 'false';

  return useMemo(() => {
    if (!taskName || !project || !tasks || tasks.length === 0) return EMPTY;

    const sorted = sortTaskSummaries(tasks, sortKey, sortAsc);
    const idx = sorted.findIndex(t => t.name === taskName);
    if (idx === -1) return EMPTY;

    return {
      prevLink: idx > 0 ? getTaskLink(sorted[idx - 1].name) : null,
      nextLink: idx < sorted.length - 1 ? getTaskLink(sorted[idx + 1].name) : null,
      position: idx + 1,
      total: sorted.length,
    };
  }, [taskName, project, tasks, sortKey, sortAsc]);
}
