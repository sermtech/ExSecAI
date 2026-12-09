import { Fragment, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, Plus, Zap } from 'lucide-react';
import type { NavChat, NavDetail, NavSelectChat } from './types';
import ChatRow from './ChatRow';
import { DENSE_HIT } from '../../ui/touch';
import { groupActiveByProject, isLiveChat, liveCount } from './nav-model';

export interface ActiveGroupProps {
  /** nav-model#activeChats, already narrowed by the filter and search. */
  chats: NavChat[];
  expanded: boolean;
  onToggle: () => void;
  selectedChatKey?: string;
  openChatKeys: ReadonlySet<string>;
  /** Project id -> name, for each project's subheader. */
  projectNames: ReadonlyMap<string, string>;
  /** Project id -> saved colour, for each subheader's band tint (absent = neutral). */
  projectColors?: ReadonlyMap<string, string | null | undefined>;
  now: number;
  onSelectChat: NavSelectChat;
  onMenuChat?: (chat: NavChat, event: React.MouseEvent | React.KeyboardEvent) => void;
  /** A terminal row's close button (ends the shell). Absent = no button. */
  onCloseTerminal?: (chat: NavChat) => void;
  /** A project subheader's "+" -- new chat or terminal in that project, as the project group's "+". */
  onNewChat: (projectId: string, anchor: HTMLElement) => void;
  /** The navigator's select mode: keys of the checked chats (absent = not selecting). */
  checkedChatKeys?: ReadonlySet<string>;
  detail: NavDetail;
  /** Display titles for duplicate titles in a project (nav-model#disambiguatedTitles). */
  displayTitles?: ReadonlyMap<string, string>;
  /** Voice "chat N" numbers by chat key (nav-model#voiceChatNumbers). */
  voiceNumbers?: ReadonlyMap<string, number>;
}

/**
 * The navigator's top group, across every project: the chats open in a tab
 * plus the recently active ones (components/chat/AGENTS.md "Active group"),
 * grouped by project under a subheader each (nav-model#groupActiveByProject:
 * projects with a running chat first). Its rows are the project groups' own
 * ChatRow, so a click does exactly what the same row does in its project.
 */
export default function ActiveGroup({
  chats, expanded, onToggle, selectedChatKey, openChatKeys, projectNames, projectColors, now, onSelectChat, onMenuChat, onCloseTerminal, onNewChat, detail, checkedChatKeys,
  displayTitles,
  voiceNumbers,
}: ActiveGroupProps) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const running = liveCount(chats);
  return (
    // A section heading and a strong hairline closing it off from the project
    // groups (owner's pick "D", 2026-10-29) -- but NO rail since 2026-11-06 (the
    // owner found the vertical marks cluttered). Its rows are COPIES: every chat
    // also stays in its project (findability, D11 reversed).
    <div role="group" aria-label="Active chats" className="relative mb-2 pb-1.5 border-b border-line-strong">
      {/* Desktop density on touch too (owner, 2026-10-20): ui/touch.ts DENSE_HIT. */}
      <div data-touch-dense="chat-nav" className="flex items-center gap-2 px-1.5 pt-2.5 pb-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} Active`}
          className={`${DENSE_HIT} grid place-items-center text-fg-muted rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <Chevron className="w-3.5 h-3.5" />
        </button>
        <Zap aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-[var(--live-text)]" />
        <span className="font-semibold text-body text-fg">Active</span>
        <span className="ml-auto font-mono text-micro text-fg-muted">
          {running > 0 ? (<><b className="font-semibold text-[var(--live-text)]">{running} running</b> / {chats.length}</>) : chats.length}
        </span>
      </div>
      {expanded && (
        <div className="flex flex-col gap-1">
          {groupActiveByProject(chats).map((group) => {
            const name = projectNames.get(group.projectId) ?? group.projectId;
            const color = projectColors?.get(group.projectId);
            const tint = color ? ({ '--project-color': color } as CSSProperties) : undefined;
            // Live chats come first in each project, so its divider goes before the first non-live row.
            const firstIdle = group.chats.findIndex((c) => !isLiveChat(c));
            const dividerAt = group.running > 0 && firstIdle > 0 ? firstIdle : -1;
            return (
              <div key={group.projectId} role="group" aria-label={`Active in ${name}`} className="flex flex-col gap-0.5">
                <div data-testid="active-project-header" data-touch-dense="chat-nav" className="flex items-center gap-2 pl-3.5 pr-1.5 pt-1 pb-1 text-micro text-fg-muted">
                  {/* The project's own colour as a swatch, so it reads as the same
                      project as its band below. Not a tint: the counts here are muted
                      text, which a tint pushes under 4.5:1 (lib/live-contrast.test.ts). */}
                  <span data-testid="project-swatch" aria-hidden="true" style={tint} className="w-2 h-2 shrink-0 rounded-sm bg-[var(--project-color,var(--status-neutral))]" />
                  <span className="font-semibold text-fg-2 truncate min-w-0" title={name}>{name}</span>
                  <span className="ml-auto font-mono shrink-0">
                    {group.running > 0
                      ? (<><b className="font-semibold text-[var(--live-text)]">{group.running} running</b> / {group.chats.length}</>)
                      : group.chats.length}
                  </span>
                  {/* The project group's own "+" (ProjectGroup.tsx), same handler and menu.
                      "(Active)" keeps its name distinct from that button's. */}
                  <button
                    type="button"
                    onClick={(e) => onNewChat(group.projectId, e.currentTarget)}
                    aria-label={`New chat in ${name} (Active)`}
                    className={`${DENSE_HIT} grid place-items-center text-fg-muted rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                {group.chats.map((chat, i) => (
                  <Fragment key={chat.key}>
                    {i === dividerAt && <div data-testid="live-divider" aria-hidden="true" className="h-px mx-3 my-1 bg-line" />}
                    <ChatRow
                      chat={chat}
                      selected={chat.key === selectedChatKey}
                      open={openChatKeys.has(chat.key)}
                      now={now}
                      onSelect={onSelectChat}
                      onMenu={onMenuChat}
                      onCloseTerminal={onCloseTerminal}
                      detail={detail}
                      checked={checkedChatKeys?.has(chat.key)}
                      live={isLiveChat(chat)}
                      displayTitle={displayTitles?.get(chat.key)}
                      voiceNumber={voiceNumbers?.get(chat.key)}
                    />
                  </Fragment>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
