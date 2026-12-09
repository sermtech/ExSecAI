import { useWorkspaces } from '../../hooks/useWorkspaces';
import type { Workspace } from '../../lib/types/workspace';
import { byRecentlyOpened } from './shell-model';

/** Every workspace, and the `max` most recently opened (the layout's "Show up to N"). */
export function useSidebarWorkspaces(max: number): { total: number; top: Workspace[] } {
  const { data } = useWorkspaces();
  const list = data ?? [];
  return { total: list.length, top: [...list].sort(byRecentlyOpened).slice(0, max) };
}
