import { useEffect } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, Folder, LayoutGrid } from 'lucide-react';
import { listThreads } from '../../lib/api/threads';
import { chatProjectsQuery } from '../../hooks/useChatProjects';
import { chatNavKey } from '../chat/nav/nav-adapter';
import { openChatInPanel } from '../../lib/chat-open';
import type { ChatProject } from '../../lib/api/chat-projects';
import type { Workspace } from '../../lib/types/workspace';
import { Icon } from '../ui/Icon';
import { isGoneError, sidebarChatLabel, shortWhen, threadNeedsYou } from './shell-model';

/** Rows nested under each workspace. */
const TREE_ROWS = 2;
/** The tree's thread poll. Home polls the same `['threads', id]` key every 30s. */
const TREE_POLL_MS = 30_000;

const rowCls = 'flex items-center gap-2 h-[30px] coarse:h-11 rounded-lg text-body';

/** The workspaces with their latest threads and chats nested under each, then "All N workspaces". */
export function WorkspaceList({ top, total }: { top: Workspace[]; total: number }) {
  const { data: chatData } = useQuery(chatProjectsQuery);
  const projects = chatData?.projects ?? [];
  return (
    <>
      {top.map((ws) => (
        <WorkspaceBranch key={ws.id} id={ws.id} name={ws.name} project={projects.find((p) => p.id === ws.id)} />
      ))}
      {total > 0 && (
        <NavLink
          to="/workspaces"
          end
          className={({ isActive }) => `${rowCls} pl-1 pr-1.5 ${isActive ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg'}`}
        >
          <span className="grid place-items-center w-6 h-6 text-fg-muted"><Icon icon={LayoutGrid} size="sm" /></span>
          <span className="truncate">All <span className="font-mono tabular-nums">{total}</span> workspaces</span>
        </NavLink>
      )}
    </>
  );
}

function WorkspaceBranch({ id, name, project }: { id: string; name: string; project: ChatProject | undefined }) {
  const qc = useQueryClient();
  // The same cache key as useThreads and Home. A 404 means the workspace was
  // deleted (in another tab, by another agent): stop polling it and refresh the
  // list it came from, which drops it (CHAT-29: 99 x 404 in minutes before).
  const { data: threads, error } = useQuery({
    queryKey: ['threads', id],
    queryFn: () => listThreads(id),
    refetchInterval: (query) => (isGoneError(query.state.error) ? false : TREE_POLL_MS),
    retry: (count, err) => !isGoneError(err) && count < 3,
  });
  const gone = isGoneError(error);
  useEffect(() => {
    if (gone) void qc.invalidateQueries({ queryKey: ['workspaces'] });
  }, [gone, qc]);
  // Threads that need the owner first (awaiting approval / review), then the
  // most recent chats. Both open where they already open today: a thread on
  // its workspace page, a chat in the chat panel.
  const live = (threads ?? []).filter(threadNeedsYou).slice(0, TREE_ROWS);
  const chats = (project?.chats ?? [])
    .filter((c) => !c.archived)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    .slice(0, Math.max(0, TREE_ROWS - live.length));

  if (gone) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <NavLink
        to={`/workspaces/${id}`}
        className={({ isActive }) => `${rowCls} pl-1 pr-1.5 font-medium ${isActive ? 'bg-surface-2 text-fg' : 'text-fg hover:bg-surface-2'}`}
      >
        <span className="grid place-items-center w-6 h-6 text-fg-muted"><Icon icon={Folder} size="sm" /></span>
        <span title={name} className="truncate">{name}</span>
      </NavLink>
      {live.map((t) => (
        <Link key={t.id} to={`/workspaces/${id}`} title={t.title} className={`${rowCls} pl-9 pr-1.5 text-fg-2 hover:bg-surface-2 hover:text-fg`}>
          <span className="truncate">{t.title || 'Thread'}</span>
          <span className="ml-auto shrink-0 inline-flex items-center gap-1 h-5 pl-1.5 pr-2 rounded-full border border-line-strong text-cap text-fg-2">
            <Icon icon={Flag} size="xs" className="text-warn" />
            {t.status === 'awaiting_approval' ? 'Approve' : 'Review'}
          </span>
        </Link>
      ))}
      {chats.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => openChatInPanel(chatNavKey(id, c.id))}
          title={sidebarChatLabel(c)}
          className={`${rowCls} pl-9 pr-1.5 text-fg-2 hover:bg-surface-2 hover:text-fg text-left`}
        >
          <span className="truncate">{sidebarChatLabel(c)}</span>
          <span className="ml-auto shrink-0 font-mono text-cap text-fg-muted tabular-nums">{shortWhen(c.updatedAt)}</span>
        </button>
      ))}
    </div>
  );
}
