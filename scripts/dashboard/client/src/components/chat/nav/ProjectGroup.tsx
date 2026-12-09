import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent } from 'react';
import { AlarmClock, AlarmClockOff, AlarmClockPlus, ChevronDown, ChevronRight, MoreHorizontal, Plus } from 'lucide-react';
import type { NavChat, NavProject, NavDetail, NavSelectChat } from './types';
import type { WakeStateKind } from '../../../lib/types';
import { projectRollup, projectRows } from './nav-model';
import ChatRow from './ChatRow';
import { StateGlyph } from './StateGlyph';
import { DENSE_HIT, TOUCH_HIT } from '../../ui/touch';

/** The drag payload type of a project header (the owner's fixed order). */
export const PROJECT_DRAG_TYPE = 'application/x-exsecai-project';

export type AgentWake = WakeStateKind | 'none';

/** The wake button's look per state: the icon, the action it names and the state it says. */
const WAKE_BUTTON: Record<AgentWake, { Icon: typeof AlarmClock; action: string; title: string; tone: string }> = {
  running: { Icon: AlarmClock, action: 'Pause', title: 'Wake-ups on. Click to pause.', tone: 'text-ok' },
  paused: { Icon: AlarmClockOff, action: 'Play', title: 'Wake-ups paused. Click to play.', tone: 'text-warn' },
  mixed: { Icon: AlarmClock, action: 'Play', title: 'Some wake-ups paused. Click to play all.', tone: 'text-warn' },
  none: { Icon: AlarmClockPlus, action: 'Set up', title: 'No wake-ups. Click to set them up.', tone: 'text-fg-muted' },
};

export interface ProjectGroupProps {
  project: NavProject;
  expanded: boolean;
  onToggle: () => void;
  /** The globally-unique NavChat.key of the selected chat, if any is in this project. */
  selectedChatKey?: string;
  now: number;
  onSelectChat: NavSelectChat;
  onMenuChat?: (chat: NavChat, event: React.MouseEvent | React.KeyboardEvent) => void;
  /** A terminal row's close button (ends the shell). Absent = no button. */
  onCloseTerminal?: (chat: NavChat) => void;
  /** The navigator's select mode: keys of the checked chats (absent = not selecting). */
  checkedChatKeys?: ReadonlySet<string>;
  onNewChat: (projectId: string, anchor: HTMLElement) => void;
  /** The band's "..." button (an Agent or Workspace group's menu). Absent = no button. */
  onMenuProject?: (project: NavProject, anchor: HTMLElement) => void;
  /** List density. Defaults to 'standard'. */
  detail?: NavDetail;
  /** NavChat.keys open in a chat-panel tab; those rows carry the open marker. */
  openChatKeys?: ReadonlySet<string>;
  /** Display titles for duplicate titles in a project (nav-model#disambiguatedTitles),
   *  keyed by NavChat.key; absent = every row shows its own title. */
  displayTitles?: ReadonlyMap<string, string>;
  /** Voice "chat N" numbers by chat key (nav-model#voiceChatNumbers). */
  voiceNumbers?: ReadonlyMap<string, number>;
  /** "Show N more" was pressed: list every chat (chat_nav.expandedAll). */
  showAll?: boolean;
  /** "Show N more" / "Show fewer". Absent = every chat is listed (no cap). */
  onToggleShowAll?: (projectId: string) => void;
  /** An agent's wake-ups (GET /api/agents/wake-state); 'none' = the agent has no wake-up. Absent = not
   *  known yet (or not an agent): no button, never a guessed state. */
  wake?: AgentWake;
  /** The wake button: the host pauses ('running'), plays ('paused', 'mixed') or opens the wake editor ('none'). */
  onWake?: (projectId: string, wake: AgentWake) => void;
  /** Alt+Up / Alt+Down on the chevron: move this project by `delta` places. */
  onMoveProject?: (projectId: string, delta: number) => void;
  /** A header dropped on this one: place `draggedId` before this project. Absent = not draggable. */
  onDropProject?: (draggedId: string, beforeId: string) => void;
}

/**
 * One project: a header BAND tinted with the project's own colour, then its chat rows
 * (docs/plans/2026-11-06-chat-nav-findability.md). A chat is always listed in its
 * project -- the Active group copies, never moves -- and a collapsed project still
 * lists the chats that need you (nav-model#projectRows).
 */
export default function ProjectGroup({
  project,
  expanded,
  onToggle,
  selectedChatKey,
  now,
  onSelectChat,
  onMenuChat,
  onCloseTerminal,
  onNewChat,
  onMenuProject,
  detail = 'standard',
  openChatKeys,
  checkedChatKeys,
  displayTitles,
  voiceNumbers,
  showAll = false,
  onToggleShowAll,
  onMoveProject,
  onDropProject,
  wake,
  onWake,
}: ProjectGroupProps) {
  const { rows, hidden } = projectRows(project.chats, {
    expanded,
    // No cap handler = nothing to press, so list everything rather than hide rows.
    showAll: showAll || !onToggleShowAll,
    selectedKey: selectedChatKey,
    openKeys: openChatKeys ?? NONE,
  });
  // What the cap would hold back -- non-zero means "Show fewer" has something to fold.
  const cappable = !!onToggleShowAll && expanded && projectRows(project.chats, {
    expanded, showAll: false, selectedKey: selectedChatKey, openKeys: openChatKeys ?? NONE,
  }).hidden > 0;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  // The band's hue. Absent (General, or a workspace with no saved colour) = the
  // neutral band in index.css#nav-project-band -- never a guessed hue.
  const bandStyle = project.color ? ({ '--project-color': project.color } as CSSProperties) : undefined;
  // An AGENT group (an agent's chats) carries its own marks on the band: the loudest
  // state among its chats (the same glyphs the rows and the jump strip use), and a red
  // mark when the agent's pack does not load.
  const loudest = project.kind === 'agent' ? projectRollup(project).loudest : 'idle';
  // The agent's wake button, when its state is known and the host handles a click.
  const wakeButton = project.kind === 'agent' && onWake ? wake : undefined;

  const onChevronKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    // Alt+Shift+Down is the jump strip's Next (ChatNavigator): never a move.
    if (!onMoveProject || !e.altKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onMoveProject(project.id, e.key === 'ArrowUp' ? -1 : 1);
  };
  const dragProps = onDropProject
    ? {
        draggable: true,
        onDragStart: (e: DragEvent<HTMLDivElement>) => {
          e.dataTransfer.setData(PROJECT_DRAG_TYPE, project.id);
          e.dataTransfer.effectAllowed = 'move';
        },
        onDragOver: (e: DragEvent<HTMLDivElement>) => {
          if (!Array.from(e.dataTransfer.types).includes(PROJECT_DRAG_TYPE)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        },
        onDrop: (e: DragEvent<HTMLDivElement>) => {
          const dragged = e.dataTransfer.getData(PROJECT_DRAG_TYPE);
          if (!dragged) return;
          e.preventDefault();
          if (dragged !== project.id) onDropProject(dragged, project.id);
        },
      }
    : {};
  // A click anywhere on the band (not on its buttons) toggles, as the chevron does.
  const onBandClick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    onToggle();
  };

  return (
    <div data-project-id={project.id}>
      {/* Sticky inside the navigator's scrolling list, so a long project keeps its
          name in view; opaque (index.css#nav-project-band lays the tint over the pane). */}
      {/* Desktop density on touch too (owner, 2026-10-20): ui/touch.ts DENSE_HIT. */}
      <div
        data-testid="project-band"
        data-touch-dense="chat-nav"
        style={bandStyle}
        onClick={onBandClick}
        {...dragProps}
        title={onDropProject ? 'Drag to reorder (or Alt+Up / Alt+Down on the arrow)' : undefined}
        className="nav-project-band sticky top-0 z-sticky flex items-center gap-2 mt-1 px-1.5 py-1.5 rounded-md cursor-pointer"
      >
        <button
          type="button"
          onClick={onToggle}
          onKeyDown={onChevronKey}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${project.name}`}
          aria-keyshortcuts={onMoveProject ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          className={`${DENSE_HIT} grid place-items-center text-fg-2 rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <Chevron className="w-3.5 h-3.5" />
        </button>
        {/* --text-emphasis: the one ink held to 4.5:1 on every band (lib/live-contrast.test.ts). */}
        <span className="font-semibold text-body text-[var(--text-emphasis)] truncate min-w-0" title={project.name}>{project.name}</span>
        {project.agentError && (
          <span data-testid="agent-error" title={project.agentError} className="shrink-0">
            <StateGlyph state="error" />
          </span>
        )}
        {(loudest === 'error' || loudest === 'running' || loudest === 'unread') && (
          <span data-testid="agent-attention" className="shrink-0"><StateGlyph state={loudest} /></span>
        )}
        {wakeButton && (() => {
          const w = WAKE_BUTTON[wakeButton];
          return (
            <button
              type="button"
              data-testid="agent-wake"
              data-wake={wakeButton}
              onClick={() => onWake!(project.id, wakeButton)}
              aria-label={`${w.action} wake-ups of ${project.name}`}
              title={w.title}
              className={`${DENSE_HIT} ml-auto grid place-items-center ${w.tone} rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
            >
              <w.Icon className="w-3.5 h-3.5" />
            </button>
          );
        })()}
        <button
          type="button"
          onClick={(e) => onNewChat(project.id, e.currentTarget)}
          aria-label={`New chat in ${project.name}`}
          className={`${DENSE_HIT} ${wakeButton ? '' : 'ml-auto '}grid place-items-center text-fg-muted rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        {onMenuProject && (
          <button
            type="button"
            onClick={(e) => onMenuProject(project, e.currentTarget)}
            aria-label={`Actions for ${project.name}`}
            aria-haspopup="menu"
            // 44px on a finger: this is a new control, not the owner's dense row (the + beside it keeps DENSE_HIT).
            className={`${TOUCH_HIT} grid place-items-center text-fg-muted rounded-md p-0.5 hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {/* The folder path (detailed only) sits UNDER the band: muted text on a tint
          measured under 4.5:1 in most themes. */}
      {detail === 'detailed' && project.directory && (
        <div className="pl-8 pr-2 pt-0.5 font-mono text-micro text-fg-muted truncate" title={project.directory}>{project.directory}</div>
      )}
      {rows.length > 0 && (
        <div data-nav-place="project" className="flex flex-col gap-0.5 mt-0.5">
          {rows.map((chat) => (
            <ChatRow
              key={chat.key}
              chat={chat}
              selected={chat.key === selectedChatKey}
              open={openChatKeys?.has(chat.key) ?? false}
              now={now}
              onSelect={onSelectChat}
              onMenu={onMenuChat}
              onCloseTerminal={onCloseTerminal}
              detail={detail}
              checked={checkedChatKeys?.has(chat.key)}
              displayTitle={displayTitles?.get(chat.key)}
              voiceNumber={voiceNumbers?.get(chat.key)}
            />
          ))}
        </div>
      )}
      {cappable && onToggleShowAll && (
        <button
          type="button"
          onClick={() => onToggleShowAll(project.id)}
          className="block ml-8 my-0.5 px-1.5 py-0.5 rounded-md text-cap text-fg-muted hover:text-fg-2 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          {hidden > 0 ? `Show ${hidden} more` : 'Show fewer'}
        </button>
      )}
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();
