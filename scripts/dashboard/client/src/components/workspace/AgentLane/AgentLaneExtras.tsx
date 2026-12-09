import { RotateCcw, MoreHorizontal, ChevronDown, Check } from 'lucide-react';
import type { AgentChatSummary, ContextLevel } from '../../../hooks/useWorkspaceAgentSocket';
import { DropdownMenu } from '../../DropdownMenu';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import WorkspaceExplorerToggles from '../WorkspaceExplorerToggles';

/**
 * The controls that exist ONLY on the workspace agent, rendered into
 * ChatSurfaceHeader's `headerExtras` slot: the cost chip, the Context level
 * selector, the page explorer's Files and Changes toggles, and the
 * Recent-sessions overflow.
 *
 * This is the residue of AgentLaneHeader after the consolidation. Everything it
 * shared with the main chat -- the backend pills, the model picker, the
 * connection dot, New session, and the voice controls that used to sit in a
 * strip of their own below it -- is now the shell's, rendered identically on
 * both surfaces. What is left here is genuinely workspace-specific and has no
 * main-chat counterpart.
 *
 * Both lists open in DropdownMenu, which portals to the body. They used to be
 * absolute popovers inside ChatSurfaceHeader's overflow-hidden row and opened
 * clipped to nothing. When `compact` (a phone, or a lane the review pane or a
 * docked chat has narrowed -- AgentLane measures it), Files and Changes go
 * icon-only and the Context levels join the More menu.
 *
 * Context is a 4-LEVEL selector where the main chat has two independent
 * toggles. Per decision D4 they occupy the same header position; unifying them
 * into one control would mean conflating two different server contracts (an
 * enum sent as `contextLevel` versus two booleans sent as prompt options).
 */

export interface AgentLaneExtrasProps {
  /** Folded layout: decided by the lane's own width, not the viewport (CODE-05). */
  compact: boolean;
  contextLevel: ContextLevel | 'none';
  onContextLevelChange: (level: ContextLevel | 'none') => void;
  /** Per-session accumulated USD (Claude only; Pi reports none, so 0 hides it). */
  cost: number;
  chats: AgentChatSummary[];
  activeChatId: string | null;
  onOpenChat: (chatId: string) => void;
  onReset: () => void;
}

const CONTEXT_OPTIONS: Array<{ value: ContextLevel | 'none'; label: string; hint: string }> = [
  { value: 'none', label: 'None', hint: 'No extra context -- just the chat + project files' },
  { value: 'minimal', label: 'Minimal', hint: 'Workspace context.md only' },
  { value: 'standard', label: 'Standard', hint: 'context.md + memory search' },
  { value: 'full', label: 'Full', hint: 'context.md + memory + knowledge-graph + insights' },
];

// 32px with a mouse, 44px on a finger (the OverflowMenu row height).
const MENU_ROW =
  'flex w-full items-center gap-2 px-3 py-2 min-h-8 coarse:min-h-11 text-left ' +
  'hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70';

const MENU_HEADING = 'px-3 py-1.5 text-cap font-semibold text-fg-2';

export default function AgentLaneExtras({
  compact,
  contextLevel,
  onContextLevelChange,
  cost,
  chats,
  activeChatId,
  onOpenChat,
  onReset,
}: AgentLaneExtrasProps) {
  const activeCtx = CONTEXT_OPTIONS.find((o) => o.value === contextLevel) ?? CONTEXT_OPTIONS[2];

  const contextRows = (close: () => void) => CONTEXT_OPTIONS.map((opt) => (
    <button
      key={opt.value}
      type="button"
      onClick={() => { onContextLevelChange(opt.value); close(); }}
      className={`${MENU_ROW} items-start border-b border-line last:border-b-0`}
    >
      <span className="w-4 shrink-0 pt-0.5">
        {opt.value === contextLevel && <Icon icon={Check} size="sm" className="text-accent" />}
      </span>
      <span className="min-w-0">
        <span className="block text-body text-fg">{opt.label}</span>
        <span className="block text-mini text-fg-muted">{opt.hint}</span>
      </span>
    </button>
  ));

  return (
    <div className="shrink-0 flex items-center gap-1 coarse:gap-2">
      {/* Per-session cost (Claude only; Pi reports none so the chip stays hidden). */}
      {cost > 0 && (
        <span
          className="inline-flex items-center px-2 py-1 rounded-md text-mini font-mono text-fg-2 border border-line tabular-nums"
          title="Accumulated cost this session (USD)"
        >
          ${cost.toFixed(4)}
        </span>
      )}

      {/* Context level selector (in the More menu on a compact width) */}
      {!compact && (
        <DropdownMenu
          title="Context injection level"
          panelClassName="w-64"
          trigger={
            <button
              type="button"
              title="Context injection level"
              className="relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md whitespace-nowrap text-cap text-fg-2 border border-line hover:border-[var(--border-hover)] hover:text-fg before:absolute before:content-[''] before:-inset-px coarse:min-h-11 transition-press duration-100 active:scale-[0.97]"
            >
              Context: {activeCtx.label}
              <Icon icon={ChevronDown} size="xs" />
            </button>
          }
        >
          {contextRows}
        </DropdownMenu>
      )}

      <WorkspaceExplorerToggles iconOnly={compact} />

      {/* Recent sessions. New session lives in the shell header now, but it is
          repeated here because this menu is also the list, and reaching a past
          session should not need two different controls. */}
      <DropdownMenu
        title="New session and history"
        panelClassName="w-64"
        trigger={<IconButton icon={MoreHorizontal} label="More actions" variant="secondary" size="sm" />}
      >
        {(close) => (
          <>
            {compact && (
              <>
                <div className={MENU_HEADING}>Context: {activeCtx.label}</div>
                {contextRows(close)}
                <div className="h-px bg-line" />
              </>
            )}
            <button
              type="button"
              onClick={() => { onReset(); close(); }}
              className={MENU_ROW}
            >
              <Icon icon={RotateCcw} size="sm" className="text-fg-2" />
              <span className="text-body text-fg">New session</span>
            </button>
            <div className="h-px bg-line" />
            <div className={MENU_HEADING}>Recent sessions</div>
            {chats.length === 0 ? (
              <div className="px-3 pb-3 text-cap text-fg-muted">No past sessions.</div>
            ) : (
              <div className="max-h-[300px] overflow-y-auto">
                {chats.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { onOpenChat(c.id); close(); }}
                    className={`${MENU_ROW} border-b border-line last:border-b-0 ${
                      c.id === activeChatId ? 'bg-surface-2' : ''
                    }`}
                  >
                    <span className="w-4 shrink-0">
                      {c.id === activeChatId && <Icon icon={Check} size="sm" className="text-fg-2" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body text-fg">
                      {c.title || c.preview || 'Untitled session'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </DropdownMenu>
    </div>
  );
}
