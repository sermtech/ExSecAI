import type { ComponentProps, ReactNode } from 'react';
import { Edit3, GitBranch } from 'lucide-react';
import ChatFactoryIndicator from './ChatFactoryIndicator';
import { RewindUndoBanner } from './RewindUndoBanner';
import ChatMessageList, { type ChatMessageListProps } from './ChatMessageList';
import SubagentPanel from '../task-detail/SubagentPanel';
import type { TraceEvent } from '../../lib/types';
import { EMPTY_CHAT_TITLE } from './nav/nav-model';

type FactoryStages = ComponentProps<typeof ChatFactoryIndicator>['stages'];

/**
 * Presentational center column of the chat panel: factory indicator, the
 * active-chat title (with inline rename), branch/rewind banners, the message
 * list, and a composer slot. All state + handlers stay in ChatPanel.
 */
export interface ChatContentViewProps {
  // Factory pipeline indicator
  factoryStages: FactoryStages;
  isFactoryRunning: boolean;
  onSkipFactory: () => void;
  /** `subtask_*` events for this chat's subagents. SubagentPanel renders
   *  nothing when empty, so no chat without subagents gains a row. */
  subagentTrace: TraceEvent[];
  // Active chat title + inline rename
  chatId: string | null;
  chatTitle: string | null;
  /** What to call the chat while it has no title of its own: the name the
   *  navigator derives (its first message), so the title row, the tab and the
   *  row agree (CHAT-11). */
  fallbackTitle?: string;
  /** Draw the title row. False on a phone, whose header names the chat
   *  already (CHAT-03: the row cost the transcript 44px). Rename stays in the
   *  navigator's row menu. */
  showTitle?: boolean;
  titleEditing: boolean;
  titleDraft: string;
  onTitleDraftChange: (value: string) => void;
  onStartTitleEdit: () => void;
  onCommitTitleEdit: () => void;
  onCancelTitleEdit: () => void;
  // Branch source
  parentChatId: string | null;
  onOpenParent: (id: string) => void;
  // Rewind undo banner
  rewindUndo: { preview: string } | null;
  onUndoRewind: () => void;
  // Message list (props forwarded verbatim) + composer slot
  messageListProps: ChatMessageListProps;
  composer: ReactNode;
}

export default function ChatContentView({
  factoryStages,
  isFactoryRunning,
  onSkipFactory,
  subagentTrace,
  chatId,
  chatTitle,
  fallbackTitle = EMPTY_CHAT_TITLE,
  showTitle = true,
  titleEditing,
  titleDraft,
  onTitleDraftChange,
  onStartTitleEdit,
  onCommitTitleEdit,
  onCancelTitleEdit,
  parentChatId,
  onOpenParent,
  rewindUndo,
  onUndoRewind,
  messageListProps,
  composer,
}: ChatContentViewProps) {
  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <ChatFactoryIndicator
        stages={factoryStages}
        isRunning={isFactoryRunning}
        onSkip={onSkipFactory}
      />

      {/* Subagents this chat turn spawned: step N/max, elapsed, last tool, cost,
          and a kill button. The SAME component the task page uses -- a chat
          subagent and a task subagent are the same thing running in a different
          process, so a second panel would be a second definition of "running". */}
      <div className="px-3 shrink-0">
        <SubagentPanel traceEvents={subagentTrace} />
      </div>

      {/* Active chat title + inline rename */}
      {chatId && showTitle && (
        <div className="h-9 coarse:h-11 flex items-center justify-between px-4 text-body text-fg border-b border-line shrink-0">
          {titleEditing ? (
            <input
              type="text"
              autoFocus
              aria-label="Chat title"
              value={titleDraft}
              onChange={(e) => onTitleDraftChange(e.target.value)}
              onBlur={onCommitTitleEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); onCommitTitleEdit(); }
                else if (e.key === 'Escape') { e.preventDefault(); onCancelTitleEdit(); }
              }}
              className="flex-1 mr-2 px-1.5 py-0.5 rounded-md bg-surface border border-[var(--border-focus)] text-body coarse:text-base text-fg outline-none min-w-0"
            />
          ) : (
            <button
              onClick={onStartTitleEdit}
              className="flex items-center gap-1.5 min-w-0 coarse:min-h-11 truncate text-left font-medium hover:text-fg-2 transition-colors active:opacity-70"
              title="Click to rename"
            >
              <span className="truncate">{chatTitle || fallbackTitle}</span>
              <Edit3 className="w-3 h-3 shrink-0 text-fg-muted" />
            </button>
          )}
        </div>
      )}

      {/* Branch source banner -- present only on branch/fork chats */}
      {parentChatId && (
        <div className="flex items-center gap-1.5 px-4 py-1.5 text-cap text-fg-2 bg-surface border-b border-line shrink-0">
          <GitBranch className="w-3 h-3 shrink-0" />
          <span className="truncate">Branched from an earlier chat</span>
          <button
            onClick={() => onOpenParent(parentChatId)}
            className="ml-auto px-2 py-0.5 coarse:min-h-11 rounded-md text-cap font-medium text-fg hover:bg-surface-2 transition-colors active:opacity-70 shrink-0"
          >
            Open parent
          </button>
        </div>
      )}

      {/* Rewind undo banner -- 8 second timed, auto-dismisses */}
      {rewindUndo && <RewindUndoBanner preview={rewindUndo.preview} onUndo={onUndoRewind} />}

      <ChatMessageList {...messageListProps} />

      {composer}
    </div>
  );
}
