import { useId } from 'react';
import { Briefcase, MoreHorizontal } from 'lucide-react';
import type { NavChat, NavSelectChat } from './types';
import { ageLabel, elapsedLabel, isAttention, MANAGER_NAME, stateDotClass } from './nav-model';
import { TOUCH_HIT } from '../../ui/touch';

export interface ManagerRowProps {
  /** nav-model#managerChatOf; null = no General Manager chat exists yet. */
  manager: NavChat | null;
  now: number;
  /** The GM chat is the one on screen. */
  selected: boolean;
  /** ChatPanel#askManager: open the active GM, or make one. */
  onAskManager: () => void;
  /** Ctrl/Cmd+click (open beside) and, in select mode, the toggle -- the chat rows' own onSelect. */
  onSelect?: NavSelectChat;
  /** The chat rows' menu (rename / pin / archive / delete), for the GM chat. Absent, or no GM = no button. */
  onMenu?: (chat: NavChat, event: React.MouseEvent | React.KeyboardEvent) => void;
  /** Select mode only: the row becomes a checkbox (as a ChatRow does). */
  checked?: boolean;
}

/**
 * The General Manager, pinned above every group of the navigator under every
 * filter and search (docs/plans/2026-11-03-gm-always-on-top.md). The same handler
 * opens the active GM chat or, with none, makes one. Its chat is not repeated in
 * the groups below (ChatNavigator filters it out by key), so this row carries the
 * chat rows' own actions: the menu button, Ctrl-click beside, select mode.
 */
export default function ManagerRow({ manager, now, selected, onAskManager, onSelect, onMenu, checked }: ManagerRowProps) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const descId = `${ids}-desc`;
  const label = manager ? MANAGER_NAME : `Start ${MANAGER_NAME}`;
  const running = manager?.state === 'running';
  const elapsed = running ? elapsedLabel(manager?.startedAt, now) : '';
  const age = ageLabel(manager?.updatedAt, now);
  const selectable = checked !== undefined && !!manager;
  // What the lamp and the age say, in words: the visible forms are aria-hidden.
  const runningText = `running${elapsed ? ` ${elapsed}` : ''}${manager?.lastAction ? ` - ${manager.lastAction}` : ''}`;
  const description = manager
    ? [running ? runningText : manager.state, age ? `last activity ${age}` : ''].filter(Boolean).join(', ')
    : `no ${MANAGER_NAME} chat yet; starts one`;
  const onClick = (e: React.MouseEvent) => {
    if (manager && onSelect && (selectable || e.ctrlKey || e.metaKey)) {
      if (selectable) onSelect(manager);
      else onSelect(manager, { toSide: true });
    } else onAskManager();
  };
  return (
    // Siblings side by side, as ChatRow's button and menu: the tinted frame is the
    // wrapper, the main button takes the remaining width, the menu its own box.
    <div
      className={`mb-2 flex items-center rounded-md border border-[color-mix(in_srgb,var(--accent-primary)_35%,transparent)] bg-[var(--accent-subtle)] ${
        selected ? 'ring-1 ring-line-strong shadow-sm' : 'hover:bg-[color-mix(in_srgb,var(--accent-primary)_20%,transparent)]'
      }`}
    >
      <button
        type="button"
        role={selectable ? 'checkbox' : undefined}
        aria-checked={selectable ? checked : undefined}
        data-testid="manager-row"
        data-chat-key={manager?.key}
        // The jump strip finds every row that needs you by this (ChatNavigator#jump).
        data-attention={manager && isAttention(manager) ? manager.state : undefined}
        aria-labelledby={titleId}
        aria-describedby={descId}
        aria-current={selected ? 'true' : undefined}
        title={`${MANAGER_NAME} -- sees every agent and routes work to them`}
        onClick={onClick}
        className="flex-1 min-w-0 text-left grid grid-cols-[12px_16px_1fr_auto] gap-x-2 items-center rounded-md pl-3.5 pr-2 py-1.5 coarse:min-h-11 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
      >
        {manager
          ? <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full shrink-0 ${stateDotClass(manager.state)}`} />
          : <span aria-hidden="true" />}
        <Briefcase aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-accent" />
        <span id={titleId} className="min-w-0 text-body font-semibold text-fg truncate">{label}</span>
        <span aria-hidden="true" className="font-mono tabular-nums text-micro text-fg-muted">{manager ? age : ''}</span>
        {running && (
          <span aria-hidden="true" className="[grid-column:3/5] text-mini text-[var(--live-text)] truncate mt-px">
            <b className="font-semibold">running{elapsed ? ` ${elapsed}` : ''}</b>
            {manager?.lastAction ? ` - ${manager.lastAction}` : ''}
          </span>
        )}
        <span id={descId} className="sr-only">{description}</span>
      </button>
      {manager && onMenu && !selectable && (
        <button
          type="button"
          aria-label={`More options for ${MANAGER_NAME}`}
          onClick={(e) => { e.stopPropagation(); onMenu(manager, e); }}
          className={`${TOUCH_HIT} shrink-0 mr-1 grid place-items-center p-0.5 rounded-md text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}
