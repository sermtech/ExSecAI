import { useEffect, useRef } from 'react';
import { X, Columns2 } from 'lucide-react';
import WindowControls, { type WindowControlsProps } from './WindowControls';
import type { ChatState, Harness } from './nav/types';
import { harnessChipLabel, stateDotClass } from './nav/nav-model';
import { TOUCH_HIT } from './touch';
import { VoiceNumberBadge } from './nav/StateGlyph';

/** What one open tab shows in the strip; ChatPanel derives it from the tab + projects + activity. */
export interface ChatTabView {
  key: string;
  title: string;
  /** The project's name, drawn as "Project / Title" -- agent tabs only, so two
   *  projects' chats with the same title can be told apart. */
  project?: string;
  /** The project the tab belongs to -- General for the main chat -- so the
   *  phone's Open chats sheet can group by it while `project` is still loading. */
  projectId: string;
  harness: Harness;
  state: ChatState;
  /** Main is the panel's home and is never closed. */
  closable: boolean;
  /** The chat's voice number ("agent X chat N"; nav-model#voiceChatNumbers); absent = no badge. */
  voiceNumber?: number;
}

export interface ChatTabsProps {
  tabs: ChatTabView[];
  activeKey: string;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  /** The panel is open. The active tab is scrolled into view each time the
   *  strip comes back into sight, not only when the active tab changes
   *  (CHAT-16: a panel opened on a far-right tab showed other tabs). */
  visible?: boolean;
  /** The PANEL's window controls, drawn at the strip's right end -- in FULL
   *  SCREEN only since calm D11 (2026-10-27): docked and floating have no strip
   *  and draw them at the end of the chat's one header row. A phone draws no
   *  strip at all (its tabs are ChatTabsSheet). One definition: WindowControls. */
  windowControls?: WindowControlsProps;
  /** Split view (full screen only; docs/plans/2026-10-30-chat-split-view.md):
   *  which tab each pane shows, and the Split control. Absent: no split here. */
  split?: {
    panes: { left: string; right: string } | null;
    canSplit: boolean;
    /** The disabled button's title. */
    disabledReason: string;
    onToggle: () => void;
    /** Ctrl/Cmd+click on a tab: show it in the other pane. */
    onOpenToSide: (key: string) => void;
  };
}

const SPLIT_BTN = 'touch-compact shrink-0 grid place-items-center w-8 h-8 rounded-md text-fg-2 hover:text-fg hover:bg-surface-2 disabled:opacity-40 disabled:hover:bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

// Calm redesign: a steady dot for every state, running included -- a spinner
// per running tab was one more moving thing than a view should carry.
function TabStatus({ state }: { state: ChatState }) {
  if (state === 'idle') return null;
  return <span aria-label={state} className={`inline-block w-2 h-2 shrink-0 rounded-full ${stateDotClass(state)}`} />;
}

/**
 * The open-chat tabs above the chat (mock D): harness name, a steady dot for
 * running / queued / error / unread (from the chat-activity topic),
 * the title, and a close x. Alt+1..9 is bound by ChatPanel, which owns the state.
 */
export default function ChatTabs({
  tabs, activeKey, onActivate, onClose, visible = true, windowControls, split,
}: ChatTabsProps) {
  const paneSide = (key: string) => (split?.panes?.left === key ? 'L' : split?.panes?.right === key ? 'R' : null);
  // Whatever picked it -- this strip, Alt+N, or a row in the left pane -- the active
  // tab is brought into view when the strip has scrolled sideways past it. Also
  // when the panel opens and when the tab list changes (a restored set arrives
  // after the active key, and titles load late and widen the tabs before it).
  const stripRef = useRef<HTMLDivElement>(null);
  const tabKeys = tabs.map((t) => `${t.key}:${t.title}`).join('|');
  useEffect(() => {
    if (!visible) return;
    stripRef.current?.querySelector('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeKey, visible, tabKeys]);
  return (
    <div className="shrink-0 flex items-stretch border-b border-line bg-surface">
      <div ref={stripRef} role="tablist" aria-label="Open chats" className="flex-1 min-w-0 flex items-stretch gap-0.5 overflow-x-auto px-1 coarse:[scrollbar-width:none] coarse:[&::-webkit-scrollbar]:hidden">
      {tabs.map((tab, i) => {
        const active = tab.key === activeKey;
        const label = tab.project ? `${tab.project} / ${tab.title}` : tab.title;
        const side = paneSide(tab.key);
        return (
          // The active tab is the raised surface (calm redesign), not an
          // accent underline.
          <div
            key={tab.key}
            className={`group flex items-center gap-1.5 max-w-[220px] min-w-0 shrink-0 my-1 pl-2 pr-1 text-cap rounded-md ${
              active
                ? 'text-fg bg-surface-2'
                : 'text-fg-2 hover:bg-surface-2'
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              title={i < 9 ? `${label} (Alt ${i + 1})` : label}
              onClick={(e) => {
                if (split && (e.ctrlKey || e.metaKey)) split.onOpenToSide(tab.key);
                else onActivate(tab.key);
              }}
              className="touch-compact flex items-center gap-1.5 min-w-0 h-7 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] rounded-md"
            >
              <span className="font-mono text-micro text-fg-muted shrink-0">
                {harnessChipLabel(tab.harness)}
              </span>
              <TabStatus state={tab.state} />
              <span className={`truncate ${tab.state === 'unread' || active ? 'font-medium' : ''}`}>
                {tab.project && <span className="text-fg-muted font-normal">{tab.project} / </span>}
                {tab.title}
              </span>
              {/* After the title, never before it (owner, 2026-11-09). */}
              {tab.voiceNumber !== undefined && <VoiceNumberBadge number={tab.voiceNumber} />}
              {side && (
                <span
                  aria-label={side === 'L' ? 'in the left pane' : 'in the right pane'}
                  className="shrink-0 rounded-sm px-1 text-micro font-semibold text-accent bg-surface"
                >
                  {side}
                </span>
              )}
            </button>
            {tab.closable && (
              <button
                type="button"
                aria-label={`Close ${label}`}
                onClick={() => onClose(tab.key)}
                className={`${TOUCH_HIT} grid place-items-center shrink-0 w-6 h-6 rounded-md text-fg-muted hover:text-fg hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        );
      })}
      </div>
      {split && (
        <div className="shrink-0 flex items-center pl-1">
          <button
            type="button"
            aria-label={split.panes ? 'Single view' : 'Split view'}
            aria-pressed={split.panes !== null}
            disabled={!split.canSplit}
            title={split.canSplit
              ? `${split.panes ? 'Single view' : 'Split view'} (Ctrl+\\, Ctrl+click a tab to open it beside)`
              : split.disabledReason}
            onClick={split.onToggle}
            className={SPLIT_BTN}
          >
            <Columns2 className="w-4 h-4" />
          </button>
        </div>
      )}
      {windowControls && (
        <div className="shrink-0 flex items-center pr-1">
          <WindowControls {...windowControls} />
        </div>
      )}
    </div>
  );
}
