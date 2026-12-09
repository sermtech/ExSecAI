import { useId } from 'react';
import { X, PanelLeft, SquarePen, Terminal, Folder } from 'lucide-react';
import { GENERAL_PROJECT_ID } from '../../lib/api/chat-projects';
import type { ChatState } from './nav/types';
import { stateDotClass } from './nav/nav-model';
import type { ChatTabView } from './ChatTabs';
import { TOUCH_HIT } from './touch';

/** Same colours as the navigator's rows; only running / unread / error speak up. */
const LOUD_DOT: Partial<Record<ChatState, string>> = {
  running: 'bg-info',
  error: 'bg-err',
  unread: 'bg-accent',
};

/** A "Running elsewhere" row: a navigator chat key, its title and project name. */
export interface RunningChatView {
  key: string;
  title: string;
  project: string;
}

export interface OpenChatsListProps {
  /** `menu`: the desktop header title's popover (rows are menu items, with the
   *  shortcut hints). `sheet`: a phone's bottom sheet (plain 44px rows, plus Files). */
  variant: 'menu' | 'sheet';
  tabs: ChatTabView[];
  activeKey: string;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onAllChats: () => void;
  onNewChat: () => void;
  onOpenTerminal: () => void;
  /** A phone's way to the explorer; the desktop has a header control for it. */
  onOpenFiles?: () => void;
  /** The loudest state across every chat, for the "All chats" row's dot. */
  navLoudest?: ChatState;
  /** Running agents whose chat is not open (nav-model#runningElsewhere). */
  running?: RunningChatView[];
  onOpenRunning?: (key: string) => void;
  /** Dismiss the menu or sheet. Called after every pick except a tab's Close. */
  onDone: () => void;
}

/**
 * The sheet's groups: one per project, in order of its first open tab, each
 * keeping tab order. Named by the project's name, else "General" for the main
 * project, else the id -- a tab whose name has not loaded must not land under
 * another project's heading.
 */
function groupByProject(tabs: ChatTabView[]): { projectId: string; name: string; tabs: ChatTabView[] }[] {
  const groups = new Map<string, ChatTabView[]>();
  for (const tab of tabs) {
    const group = groups.get(tab.projectId);
    if (group) group.push(tab);
    else groups.set(tab.projectId, [tab]);
  }
  return [...groups].map(([projectId, rows]) => ({
    projectId,
    name: rows.find((t) => t.project)?.project ?? (projectId === GENERAL_PROJECT_ID ? 'General' : projectId),
    tabs: rows,
  }));
}

/**
 * OPEN CHATS (calm D11, mock chat.html "m-tabs" / "s-tabs"): the chats open in
 * this panel, then the way to every chat, a new chat and a terminal. ONE list
 * behind both doors -- the desktop header title (docked, floating and full
 * screen) and the phone's sheet (ChatTabsSheet) -- so the two cannot drift. It
 * replaced the docked tab strip and the Chat | Terminal switch there.
 *
 * Both group the chats under a heading per project (owner, 2026-10-28: a long
 * title used to push the inline project off a 375px row). Tabs are kept in
 * project order (chat-tabs#insertByProject), so the Nth row is still Alt+N.
 * Then "Running elsewhere": running agents whose chat is not open, lit like
 * the navigator's Active rows, no close button.
 */
export default function OpenChatsList({
  variant, tabs, activeKey, onActivate, onClose, onAllChats, onNewChat, onOpenTerminal, onOpenFiles, navLoudest,
  running, onOpenRunning, onDone,
}: OpenChatsListProps) {
  const menu = variant === 'menu';
  const role = menu ? 'menuitem' : undefined;
  const row = `w-full flex items-center gap-2.5 px-2.5 rounded-md text-body text-left text-fg-2 hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
    menu ? 'min-h-8 coarse:min-h-11' : 'min-h-11'
  }`;
  const dot = navLoudest ? LOUD_DOT[navLoudest] : undefined;
  const pick = (fn: () => void) => () => { fn(); onDone(); };
  const headingIdBase = useId();
  // Every row sits under its project's heading, so it does not repeat the project.
  const renderRow = (tab: ChatTabView) => {
    const active = tab.key === activeKey;
    const label = tab.project ? `${tab.project} / ${tab.title}` : tab.title;
    return (
      <li key={tab.key} className={`flex items-center rounded-md ${active ? 'bg-surface-2' : ''}`}>
        <button
          type="button"
          role={role}
          aria-label={tab.state === 'idle' ? label : `${label}, ${tab.state}`}
          aria-current={active || undefined}
          onClick={pick(() => onActivate(tab.key))}
          className={`${row} flex-1 min-w-0 ${active ? 'text-fg font-medium hover:bg-transparent' : ''}`}
        >
          {tab.harness === 'terminal' ? (
            <Terminal className="w-3.5 h-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          ) : (
            <span
              aria-label={tab.state === 'idle' ? undefined : tab.state}
              aria-hidden={tab.state === 'idle' || undefined}
              className={`inline-block w-2 h-2 shrink-0 rounded-full ${stateDotClass(tab.state)}`}
            />
          )}
          <span className={`truncate ${tab.state === 'unread' ? 'font-semibold text-fg' : ''}`}>
            {/* The heading names the project; the accessible name stays
                "Project / Title" like the strip's. */}
            {tab.title}
          </span>
        </button>
        {tab.closable && (
          <button
            type="button"
            aria-label={`Close ${label}`}
            onClick={() => onClose(tab.key)}
            className={`${TOUCH_HIT} grid place-items-center shrink-0 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
              menu ? 'w-7 h-7' : 'w-11 h-11'
            }`}
          >
            <X className={menu ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
          </button>
        )}
      </li>
    );
  };
  return (
    <div className={`flex flex-col gap-0.5 ${menu ? 'w-80 max-w-[calc(100vw-1rem)] p-1' : ''}`}>
      <div className="px-2.5 pt-1 pb-1 text-cap font-medium text-fg-muted">Open chats</div>
      <ul aria-label="Open chats" className="flex flex-col gap-1.5">
        {groupByProject(tabs).map((group, i) => (
          <li key={group.projectId}>
            <div role="group" aria-labelledby={`${headingIdBase}-${i}`}>
              <div id={`${headingIdBase}-${i}`} className="px-2.5 pt-1 pb-0.5 text-cap font-semibold text-fg truncate">
                {group.name}
              </div>
              <ul className="flex flex-col gap-0.5">
                {group.tabs.map((tab) => renderRow(tab))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
      {running && running.length > 0 && onOpenRunning && (
        <div role="group" aria-labelledby={`${headingIdBase}-running`} className="mt-1.5">
          <div id={`${headingIdBase}-running`} className="px-2.5 pt-1 pb-0.5 text-cap font-semibold text-fg">
            Running elsewhere
          </div>
          <ul className="flex flex-col gap-0.5">
            {running.map((c) => (
              <li key={c.key}>
                <button
                  type="button"
                  role={role}
                  data-live="true"
                  aria-label={`${c.project} / ${c.title}, running`}
                  onClick={pick(() => onOpenRunning(c.key))}
                  className={`${row} bg-[var(--live-wash)]`}
                >
                  <span aria-hidden="true" className={`inline-block w-2 h-2 shrink-0 rounded-full ${stateDotClass('running')}`} />
                  <span className="truncate">
                    {c.title}
                    <span className="ml-1.5 text-fg-muted font-normal">{c.project}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="my-1 border-t border-line" />
      <button type="button" role={role} className={row} onClick={pick(onAllChats)}>
        <PanelLeft className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="flex-1">All chats</span>
        {dot && <span aria-label={`Some chat is ${navLoudest}`} className={`w-2 h-2 rounded-full ${dot}`} />}
        {menu && <kbd className="font-mono text-cap leading-4 text-fg-muted border border-line rounded px-1.5 font-normal">Ctrl B</kbd>}
      </button>
      <button type="button" role={role} className={row} onClick={pick(onNewChat)}>
        <SquarePen className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="flex-1">New chat</span>
        {menu && <kbd aria-hidden="true" className="font-mono text-cap leading-4 text-fg-muted border border-line rounded px-1.5 font-normal">Alt N</kbd>}
      </button>
      <button type="button" role={role} className={row} onClick={pick(onOpenTerminal)}>
        <Terminal className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
        {menu ? 'Open a terminal' : 'Terminal'}
      </button>
      {!menu && onOpenFiles && (
        <button type="button" className={row} onClick={pick(onOpenFiles)}>
          <Folder className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
          Files
        </button>
      )}
      {menu && <div className="px-2.5 pt-1.5 pb-1 text-cap text-fg-muted">Alt+1..9 or Alt+[ ] switch between open chats</div>}
    </div>
  );
}
