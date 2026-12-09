import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Plus,
  Pin,
  PinOff,
  Archive,
  ArchiveRestore,
  Trash2,
  MoreHorizontal,
  GitBranch,
  MessageCirclePlus,
  X,
} from 'lucide-react';
import { useChatHistory, type ChatSessionSummary, type HistoryFilter } from '../hooks/useChatHistory';
import { usePointerDrag } from '../hooks/usePointerDrag';
import { useConfirm } from '../contexts/confirm-context-value';
import { HISTORY_PANEL_OPEN_KEY, HISTORY_PANEL_WIDTH_KEY } from '../lib/chat-history-storage';
import TerminalRowsSection, { type TerminalRowsSectionProps } from './terminals/TerminalRowsSection';
import { HOVER_REVEAL, TOUCH_HIT } from './chat/touch';
import { IconButton } from './ui/IconButton';
import { EMPTY_CHAT_TITLE } from './chat/nav/nav-model';

const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 220;
const MAX_WIDTH = 480;

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function displayTitle(chat: ChatSessionSummary): string {
  if (chat.title) return chat.title;
  if (chat.preview) return chat.preview.slice(0, 60);
  return EMPTY_CHAT_TITLE;
}

interface ChatHistoryPanelProps {
  /** Whether the panel is mounted/visible. */
  isOpen: boolean;
  /** Close the panel. */
  onClose: () => void;
  /** Counter that bumps on every server-side chat_list_updated. */
  chatListVersion: number;
  /** The currently active chat id so that row can highlight. */
  currentChatId: string | null;
  /** Open a chat by id. */
  onOpenChat: (id: string) => void;
  /** Start a fresh chat (emits new_session over WS). */
  onNewSession: () => void;
  /** Rename a chat. */
  onRename: (id: string, title: string) => void;
  /** Toggle pinned flag. */
  onSetPinned: (id: string, pinned: boolean) => void;
  /** Toggle archived flag. */
  onSetArchived: (id: string, archived: boolean) => void;
  /** Delete a chat (soft delete: removes the file). */
  onDelete: (id: string) => void;
  /**
   * Sessions supplied by the caller instead of fetched from REST. The workspace
   * agent's arrive over its socket; passing them here is what lets that surface
   * use this panel at all. `undefined` = fetch, i.e. the main chat unchanged.
   */
  chats?: ChatSessionSummary[];
  /**
   * Which per-row actions this surface's socket actually implements.
   *
   * The workspace agent has none of them: routes/realtime/workspace-agent.js
   * handles eleven message types and rename/pin/archive/delete are not among
   * them. Rendering a Rename that silently does nothing would be worse than
   * rendering none, so the row menu is built from this.
   */
  rowActions?: { rename: boolean; pin: boolean; archive: boolean; delete: boolean };
  /**
   * Suffix for this panel's own localStorage keys (open state + width).
   *
   * Two panels now exist -- the main chat's and the workspace agent's -- and
   * they were sharing one pair of keys, so opening the workspace history also
   * flipped the main chat's panel open and the two fought over one width. Found
   * in a real browser, not by a type or a unit test, because both are just
   * strings in localStorage.
   *
   * Omitted = the original unsuffixed keys, so the main chat keeps whatever the
   * user already had and needs no migration.
   */
  storageScope?: string;
  /**
   * A project's terminals above its chats (the project page's pane): status,
   * name, close and Rename / Color / Close terminal, plus + New terminal.
   * Omitted = no section, so the main chat's panel is unchanged.
   */
  terminals?: TerminalRowsSectionProps;
}

const ALL_ROW_ACTIONS = { rename: true, pin: true, archive: true, delete: true };

/**
 * Left-docked history panel. Unlike the main ChatPanel, this one owns its
 * own storage keys (secretary-history-panel-*) so it never clobbers ChatPanel's.
 */
export default function ChatHistoryPanel({
  isOpen,
  onClose,
  chatListVersion,
  currentChatId,
  onOpenChat,
  onNewSession,
  onRename,
  onSetPinned,
  onSetArchived,
  onDelete,
  chats,
  rowActions = ALL_ROW_ACTIONS,
  storageScope,
  terminals,
}: ChatHistoryPanelProps) {
  const openKey = storageScope ? `${HISTORY_PANEL_OPEN_KEY}:${storageScope}` : HISTORY_PANEL_OPEN_KEY;
  const widthKey = storageScope ? `${HISTORY_PANEL_WIDTH_KEY}:${storageScope}` : HISTORY_PANEL_WIDTH_KEY;
  const {
    buckets,
    isLoading,
    error,
    search,
    setSearch,
    filter,
    setFilter,
  } = useChatHistory(chatListVersion, chats);

  const [width, setWidth] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(widthKey);
      const n = raw ? parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n >= MIN_WIDTH && n <= MAX_WIDTH) return n;
    } catch { /* storage unavailable -- use default */ }
    return DEFAULT_WIDTH;
  });

  useEffect(() => {
    try { localStorage.setItem(widthKey, String(width)); }
    catch { /* ignore */ }
  }, [width, widthKey]);

  useEffect(() => {
    try { localStorage.setItem(openKey, String(isOpen)); }
    catch { /* ignore */ }
  }, [isOpen, openKey]);

  // The width as it stood when the edge was grabbed. The drag reports total
  // movement from the grab point, so every frame is start + dx and a gesture
  // that pins at a limit and comes back lands exactly where it began.
  const startWidth = useRef(width);
  const resizeDrag = usePointerDrag({
    cursor: 'col-resize',
    // A resize should start on the first pixel -- there is no competing gesture
    // on an edge strip for a slop circle to disambiguate against.
    threshold: 0,
    onStart: (e) => {
      // Keeps the browser from starting a text selection in the chat list while
      // the edge is being dragged.
      e.preventDefault();
      startWidth.current = width;
    },
    onMove: ({ dx }) => {
      // Persistence is the width effect above, which runs on every committed
      // value -- so this writes localStorage during the drag, as it always did.
      setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth.current + dx)));
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="flex flex-col shrink-0 border-r border-line bg-bg h-full relative"
      style={{ width }}
    >
      {/* Header */}
      <div className="h-10 flex items-center justify-between px-3 border-b border-line shrink-0">
        <div className="flex items-center gap-1.5 text-body font-medium text-fg">
          <MessageCirclePlus className="w-3.5 h-3.5" />
          <span>Chats</span>
        </div>
        <div className="flex items-center gap-0.5">
          <IconButton icon={Plus} label="New chat" size="sm" onClick={onNewSession} />
          <IconButton icon={X} label="Hide history panel" size="sm" onClick={onClose} />
        </div>
      </div>

      {/* Search + filter */}
      <div className="px-2 pt-2 pb-1 flex flex-col gap-1.5 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search chats..."
            className="w-full pl-7 pr-2 py-1 rounded border border-line bg-surface text-body coarse:text-lead text-fg placeholder:text-[var(--text-tertiary)] outline-none focus:border-accent"
          />
        </div>
        <div className="flex items-center gap-1 text-mini">
          {(['all', 'pinned', 'archived'] as HistoryFilter[]).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              className={`${TOUCH_HIT} px-2 py-0.5 rounded capitalize transition-colors ${
                filter === f
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-muted hover:text-fg-2'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-1 pb-2">
        {terminals && <TerminalRowsSection {...terminals} />}
        {isLoading && (
          <div className="text-cap text-[var(--text-tertiary)] text-center mt-4">Loading...</div>
        )}
        {error && (
          <div className="text-cap text-err px-2 mt-2">{error}</div>
        )}
        {!isLoading && !error && (
          <>
            <Bucket
              label="Pinned"
              chats={buckets.pinned}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            <Bucket
              label="Today"
              chats={buckets.today}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            <Bucket
              label="Yesterday"
              chats={buckets.yesterday}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            <Bucket
              label="Previous 7 days"
              chats={buckets.last7}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            <Bucket
              label="Previous 30 days"
              chats={buckets.last30}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            <Bucket
              label="Older"
              chats={buckets.older}
              currentChatId={currentChatId}
              onOpen={onOpenChat}
              onRename={onRename}
              onSetPinned={onSetPinned}
              onSetArchived={onSetArchived}
              onDelete={onDelete}
              rowActions={rowActions}
            />
            {buckets.pinned.length === 0
              && buckets.today.length === 0
              && buckets.yesterday.length === 0
              && buckets.last7.length === 0
              && buckets.last30.length === 0
              && buckets.older.length === 0 && (
              <div className="text-cap text-[var(--text-tertiary)] text-center mt-4 px-3">
                {search ? 'No chats match.' : 'No chats yet. Start a conversation to see it here.'}
              </div>
            )}
          </>
        )}
      </div>

      {/* Right-edge resize handle */}
      <div
        className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-accent/30"
        title="Drag to resize"
      >
        {/* The visible strip stays 4px, but 4px is a poor target for a finger,
            so the pointer is actually taken by this transparent overlay. It
            grows OUTWARD only: the panel's own last 8px carry the list's
            scrollbar and each row's action button, and swallowing those to buy
            hit area would be a bad trade. Hovering it still lights the parent
            up because :hover matches the ancestors of the hovered element.
            touch-none is not optional: without it the browser claims the
            gesture for scrolling and pointermove stops arriving mid-drag. */}
        <div {...resizeDrag} className="absolute inset-y-0 left-0 -right-2 z-sticky cursor-col-resize touch-none" />
      </div>
    </div>
  );
}

interface BucketProps {
  rowActions: { rename: boolean; pin: boolean; archive: boolean; delete: boolean };
  label: string;
  chats: ChatSessionSummary[];
  currentChatId: string | null;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onSetPinned: (id: string, pinned: boolean) => void;
  onSetArchived: (id: string, archived: boolean) => void;
  onDelete: (id: string) => void;
}

function Bucket({
  rowActions,
  label,
  chats,
  currentChatId,
  onOpen,
  onRename,
  onSetPinned,
  onSetArchived,
  onDelete,
}: BucketProps) {
  if (chats.length === 0) return null;
  return (
    <div className="mb-2">
      <div className="px-2 pt-2 pb-1 text-cap text-fg-muted font-medium">
        {label}
      </div>
      {chats.map((chat) => (
        <ChatRow
          key={chat.id}
          chat={chat}
          active={chat.id === currentChatId}
          onOpen={onOpen}
          onRename={onRename}
          onSetPinned={onSetPinned}
          onSetArchived={onSetArchived}
          onDelete={onDelete}
          rowActions={rowActions}
        />
      ))}
    </div>
  );
}

interface ChatRowProps {
  rowActions: { rename: boolean; pin: boolean; archive: boolean; delete: boolean };
  chat: ChatSessionSummary;
  active: boolean;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onSetPinned: (id: string, pinned: boolean) => void;
  onSetArchived: (id: string, archived: boolean) => void;
  onDelete: (id: string) => void;
}

function ChatRow({
  rowActions,
  chat,
  active,
  onOpen,
  onRename,
  onSetPinned,
  onSetArchived,
  onDelete,
}: ChatRowProps) {
  const anyRowAction = rowActions.rename || rowActions.pin || rowActions.archive || rowActions.delete;
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(chat.title || '');
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 });
  const renameInputRef = useRef<HTMLInputElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (renaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renaming]);

  const handleRenameCommit = useCallback(() => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== chat.title) {
      onRename(chat.id, trimmed);
    }
    setRenaming(false);
  }, [chat.id, chat.title, onRename, renameValue]);

  const handleRenameCancel = useCallback(() => {
    setRenameValue(chat.title || '');
    setRenaming(false);
  }, [chat.title]);

  const openMenu = () => {
    if (menuButtonRef.current) {
      const rect = menuButtonRef.current.getBoundingClientRect();
      setMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    }
    setMenuOpen(true);
  };

  return (
    <div
      className={`group relative flex items-center gap-1 px-2 py-1.5 rounded text-body cursor-pointer transition-colors ${
        active
          ? 'bg-surface-2 text-fg'
          : 'text-fg-2 hover:bg-surface-2 hover:text-fg'
      }`}
      onClick={() => { if (!renaming) onOpen(chat.id); }}
    >
      {chat.parentChatId && (
        <GitBranch className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
      )}
      <div className="flex-1 min-w-0">
        {renaming ? (
          <input
            ref={renameInputRef}
            type="text"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={handleRenameCommit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleRenameCommit();
              else if (e.key === 'Escape') handleRenameCancel();
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full px-1 py-0.5 rounded bg-surface border border-accent text-body outline-none"
          />
        ) : (
          <div className="flex items-center gap-1 min-w-0">
            <span className="truncate">{displayTitle(chat)}</span>
            {chat.pinned && <Pin aria-label="Pinned" className="w-2.5 h-2.5 shrink-0 text-fg-muted" />}
          </div>
        )}
      </div>
      {!renaming && (
        <>
          <span className="font-mono tabular-nums text-micro text-fg-muted shrink-0 fine:group-hover:opacity-0 transition-opacity">
            {formatTimestamp(chat.updatedAt)}
          </span>
          {/* No trigger at all when the surface implements none of the row
              actions -- an empty menu is worse than no menu. */}
          {anyRowAction && (
            <button
              ref={menuButtonRef}
              onClick={(e) => { e.stopPropagation(); openMenu(); }}
              aria-label="Chat actions"
              // On a finger it sits in the row after the age, always visible; a mouse
              // gets the hover reveal over the age (Rule H4).
              className={`${TOUCH_HIT} ${HOVER_REVEAL} grid place-items-center shrink-0 p-0.5 rounded fine:absolute fine:right-1 text-[var(--text-tertiary)] hover:text-fg hover:bg-[var(--surface-strong)]`}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          )}
        </>
      )}

      {menuOpen && createPortal(
        <>
          <div
            className="fixed inset-0 z-max"
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); }}
          />
          <div
            className="fixed z-max w-44 rounded-md border border-line py-1 shadow-lg [background:linear-gradient(var(--bg-tertiary),var(--bg-tertiary)),var(--bg-primary)]"
            style={{ top: menuPos.top, right: menuPos.right }}
            onClick={(e) => e.stopPropagation()}
          >
            {rowActions.rename && (
            <button
              onClick={() => { setMenuOpen(false); setRenaming(true); }}
              className="w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg transition-colors"
            >
              <span>Rename</span>
            </button>
            )}
            {rowActions.pin && (
            <button
              onClick={() => { setMenuOpen(false); onSetPinned(chat.id, !chat.pinned); }}
              className="w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg transition-colors"
            >
              {chat.pinned
                ? <><PinOff className="w-3.5 h-3.5" /><span>Unpin</span></>
                : <><Pin className="w-3.5 h-3.5" /><span>Pin</span></>}
            </button>
            )}
            {rowActions.archive && (
            <button
              onClick={() => { setMenuOpen(false); onSetArchived(chat.id, !chat.archived); }}
              className="w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg transition-colors"
            >
              {chat.archived
                ? <><ArchiveRestore className="w-3.5 h-3.5" /><span>Unarchive</span></>
                : <><Archive className="w-3.5 h-3.5" /><span>Archive</span></>}
            </button>
            )}
            {rowActions.delete && (<>
            <div className="border-t border-line my-1" />
            <button
              onClick={async () => {
                setMenuOpen(false);
                const ok = await confirm({
                  title: `Delete chat "${displayTitle(chat)}"?`,
                  message: 'This cannot be undone.',
                  confirmLabel: 'Delete',
                });
                if (ok) onDelete(chat.id);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 coarse:min-h-11 text-body text-err hover:bg-err/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
            </>)}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}

