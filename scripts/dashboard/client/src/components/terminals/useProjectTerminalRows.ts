import { useMemo } from 'react';
import type { TerminalRow } from '../../lib/api/terminal';
import { useTerminalFeed } from './terminal-feed';
import { useTerminalActivity, type TerminalActivityMap } from './useTerminalActivity';
import { rowsOfProject, wsKeyOf } from './project-terminals';

/**
 * One project's terminals out of the page's live list, with the live activity
 * merged in. Null until the list has spoken: an empty list is a statement the
 * server made, never a guess.
 */
export function projectTerminalRows(
  feed: TerminalRow[] | null,
  workspaceId: string | null,
  activity: TerminalActivityMap,
): TerminalRow[] | null {
  if (!feed) return null;
  return rowsOfProject(feed, wsKeyOf(workspaceId))
    .map((r) => (activity[r.id] ? { ...r, activity: activity[r.id] } : r));
}

/**
 * READ-ONLY rows for a list that shows a project's terminals without being a
 * terminal surface (the project page's history pane). It reads the SAME feed
 * and activity topic as `useProjectTerminals`, so the two cannot disagree; it
 * deliberately has no layout, because the surface's hook owns the layout and a
 * second owner would race it with its own debounced PUTs.
 */
export function useProjectTerminalRows(workspaceId: string | null): TerminalRow[] | null {
  const feed = useTerminalFeed();
  const activity = useTerminalActivity();
  return useMemo(() => projectTerminalRows(feed, workspaceId, activity), [feed, workspaceId, activity]);
}
