import { AppWindow, Check, GitBranch, MoreHorizontal, Pin } from 'lucide-react';
import type { NavChat, NavDetail, NavSelectChat } from './types';
import { ageLabel, elapsedLabel, formatChatMeta, isAttention, isLoud } from './nav-model';
import { HarnessGlyph, StateGlyph, VoiceNumberBadge, type AttentionState } from './StateGlyph';
import TerminalStatusDot from '../../terminals/TerminalStatusDot';
import TerminalCloseButton from '../../terminals/TerminalCloseButton';
import { DENSE_HIT } from '../../ui/touch';

export interface ChatRowProps {
  chat: NavChat;
  selected: boolean;
  now: number;
  onSelect: NavSelectChat;
  /** Row menu trigger. Rendered only when supplied. A terminal row's opens the
   *  terminal variant (Rename / Color / Close terminal); the caller decides. */
  onMenu?: (chat: NavChat, event: React.MouseEvent | React.KeyboardEvent) => void;
  /** Terminal rows only: the close button, shown on hover or keyboard focus.
   *  Ends the shell (the caller confirms a running command). Absent = none. */
  onCloseTerminal?: (chat: NavChat) => void;
  /** List density (the View menu's three radio items). Defaults to 'standard' -- today's row. */
  detail?: NavDetail;
  /** Open in a chat-panel tab: a muted left bar, distinct from `selected` (the chat on screen). */
  open?: boolean;
  /** Drawn before the title -- the Active group spans projects, so its rows name theirs. */
  projectName?: string;
  /** Set only in the navigator's select mode: the row becomes a checkbox (a click
   *  toggles it via onSelect) and shows a box in place of its status dot. A
   *  terminal row is never selectable. */
  checked?: boolean;
  /** Lit as a running agent (wash, pulsing dot). Only the Active group passes it. */
  live?: boolean;
  /** What the row SAYS instead of `chat.title` (the navigator's duplicate suffix,
   *  nav-model#disambiguatedTitles). Render only: callbacks get `chat` unchanged. */
  displayTitle?: string;
  /** The chat's voice number ("agent X chat N"), drawn as a small badge; absent = none. */
  voiceNumber?: number;
}

// The second line says the state in WORDS (C3); the elapsed time sits at the
// right beside the Running ring (findability, 2026-11-06).
function SecondLine({ chat }: { chat: NavChat }) {
  if (chat.state === 'running') {
    return (
      <div className="[grid-column:2/4] text-mini text-[var(--live-text)] truncate mt-px">
        <b className="font-semibold">running</b>
        {chat.lastAction ? ` - ${chat.lastAction}` : ''}
      </div>
    );
  }
  if (chat.state === 'queued') {
    return (
      <div className="[grid-column:2/4] text-mini text-fg-muted truncate mt-px">
        <b className="font-semibold">queued</b>
      </div>
    );
  }
  if (chat.state === 'error') {
    return (
      <div className="[grid-column:2/4] text-mini text-err truncate mt-px">
        <b className="font-semibold">error</b>
        {chat.errorText ? ` - ${chat.errorText}` : ''}
      </div>
    );
  }
  return null;
}

/** Quoted, muted, one-line-truncated preview -- 'detailed' rows only. */
function PreviewLine({ preview }: { preview: string }) {
  return (
    <div className="[grid-column:2/4] text-mini text-fg-muted truncate mt-0.5">
      &ldquo;{preview}&rdquo;
    </div>
  );
}

function MetaLine({ chat }: { chat: NavChat }) {
  const meta = formatChatMeta(chat);
  if (!meta) return null;
  return <div className="[grid-column:2/4] text-mini text-fg-muted truncate">{meta}</div>;
}

/** One chat row in the navigator, exactly as mock D. */
function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid place-items-center w-3 h-3 rounded-[3px] border shrink-0 ${
        checked ? 'bg-accent border-accent' : 'border-fg-muted'
      }`}
    >
      {checked && <Check className="w-2.5 h-2.5 text-on-accent" strokeWidth={3} />}
    </span>
  );
}

export default function ChatRow({ chat, selected, now, onSelect, onMenu, onCloseTerminal, detail = 'standard', open = false, projectName, checked, live = false, displayTitle, voiceNumber }: ChatRowProps) {
  const title = displayTitle ?? chat.title;
  const selectable = checked !== undefined && chat.harness !== 'terminal';
  const loud = isLoud(chat);
  const attention = isAttention(chat) ? (chat.state as AttentionState) : null;
  // A terminal with a command running reads like a running chat (owner, 2026-11-06):
  // bright title, the blue ring + elapsed. An open idle shell is normal text; a
  // stopped one recedes. Still never "needs you" -- the jump strip is for chats.
  const termRunning = chat.terminal?.activity.status === 'running';
  const terminalState = chat.terminal ? (termRunning ? 'running' : chat.terminal.alive ? 'open' : 'stopped') : undefined;
  const running = chat.state === 'running' || termRunning;
  const startedAt = termRunning ? (chat.terminal?.activity.commandStartedAt ?? undefined) : chat.startedAt;
  // Three brightness levels (findability spec): a chat that needs you is bright,
  // the chat on screen is plain text, and an idle row recedes to muted.
  const titleTone = chat.state === 'unread'
    ? 'font-semibold text-fg'
    : attention || termRunning || selected
      ? 'font-medium text-fg'
      : chat.state === 'queued' || terminalState === 'open' ? 'text-fg-2' : 'text-fg-muted';
  const compact = detail === 'compact';
  const detailed = detail === 'detailed';

  const activate = () => onSelect(chat);
  const onClick = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) onSelect(chat, { toSide: true });
    else activate();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Ignore a keydown that only reached this row by BUBBLING from the nested
    // "More options" button -- preventDefault here would cancel that button's
    // own Enter/Space default action (its native click), leaving rename / pin /
    // archive / delete keyboard-unreachable and selecting the row instead.
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate();
    }
  };

  return (
    <div
      role={selectable ? 'checkbox' : 'button'}
      aria-checked={selectable ? checked : undefined}
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      data-open={open ? 'true' : undefined}
      data-live={live ? 'true' : undefined}
      data-state={chat.state}
      data-attention={attention ?? undefined}
      data-terminal={terminalState}
      data-chat-key={chat.key}
      // Desktop density on touch too (owner, 2026-10-20): its controls use
      // DENSE_HIT, and touch-target-gate skips the 44px check inside this row.
      data-touch-dense="chat-nav"
      onClick={onClick}
      onKeyDown={onKeyDown}
      // Selected = a RAISED KEY (owner's pick "3", 2026-10-29): the raised
      // surface plus a neutral strong outline and shadow-sm, the design system's
      // latched-key shadow. Never an accent bar or coloured edge (C4); a live
      // row keeps its wash, which says "running" in place.
      className={`group relative grid grid-cols-[12px_1fr_auto] gap-x-2 items-center rounded-md pl-3.5 pr-2 py-[5px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
        selected
          ? `${live ? 'bg-[var(--live-wash-strong)]' : 'bg-surface-2'} text-fg ring-1 ring-line-strong shadow-sm`
          : live
            ? 'bg-[var(--live-wash)]'
            : 'hover:bg-surface-2'
      }`}
    >
      {/* The left column holds only select mode's checkbox: an idle row has no
          dot (findability, 2026-11-06) and every state glyph sits at the right. */}
      {selectable ? <CheckBox checked={checked === true} /> : <span aria-hidden="true" />}
      <span className="flex items-center gap-1.5 min-w-0 text-body">
        {projectName && (
          <span className="text-mini text-fg-muted truncate shrink-0 max-w-[40%]" title={projectName}>
            {projectName}
          </span>
        )}
        {/* Every density, compact too (chat UX F): which harness runs a chat is
            the one fact a row cannot be read without -- a small glyph named in
            words (accessible name + tooltip), never a colour. */}
        <HarnessGlyph harness={chat.harness} />
        {!compact && chat.branch && (
          <GitBranch aria-label="Branch" className="w-3 h-3 shrink-0 text-fg-muted" />
        )}
        <span className={`truncate ${titleTone}`}>
          {title}
        </span>
        {!compact && chat.pinned && <Pin aria-label="Pinned" className="w-2.5 h-2.5 shrink-0 text-fg-muted" />}
      </span>
      <span data-testid="row-state" className="flex items-center gap-1 shrink-0">
        {/* The voice number at the right, with the state glyphs (owner, 2026-11-09). */}
        {voiceNumber !== undefined && <VoiceNumberBadge number={voiceNumber} />}
        {open && (
          // Open in a tab: a small muted tab icon at the right (owner, 2026-11-06),
          // distinct from `selected`; no bar on the row's left edge.
          <span data-testid="open-marker" role="img" title="Open in a tab" aria-label="Open in a tab" className="grid place-items-center text-fg-muted">
            <AppWindow aria-hidden="true" className="w-3 h-3" />
          </span>
        )}
        {chat.terminal && !termRunning && (
          // A terminal's status is its shell's (the same dot as its tab).
          <span className="grid place-items-center shrink-0"><TerminalStatusDot activity={chat.terminal.activity} /></span>
        )}
        {attention && <StateGlyph state={attention} />}
        {termRunning && <StateGlyph state="running" />}
        {/* A running row (chat turn or terminal command) shows its elapsed time in place of the age, in the live colour. */}
        {running
          ? <span className="font-mono tabular-nums text-micro font-semibold text-[var(--live-text)]">{elapsedLabel(startedAt, now)}</span>
          : <span className="font-mono tabular-nums text-micro text-fg-muted">{ageLabel(chat.updatedAt, now)}</span>}
        {onCloseTerminal && chat.harness === 'terminal' && (
          <TerminalCloseButton dense name={title} onClose={() => onCloseTerminal(chat)} />
        )}
        {onMenu && (
          <button
            type="button"
            aria-label={`More options for ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onMenu(chat, e);
            }}
            className={`${DENSE_HIT} grid place-items-center p-0.5 rounded-md text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        )}
      </span>
      {!compact && loud && <SecondLine chat={chat} />}
      {detailed && chat.preview && <PreviewLine preview={chat.preview} />}
      {detailed && <MetaLine chat={chat} />}
    </div>
  );
}
