import { useState, useEffect, useCallback, useMemo, useRef, type RefObject } from 'react';
import { GitBranch, Loader2, Search, GitCompare, ChevronDown } from 'lucide-react';
import type { ContextLevel } from '../../../hooks/useWorkspaceAgentSocket';
import { useWorkspaceAgent } from '../../../hooks/useWorkspaceAgent';
import { useAttachments } from '../../../hooks/useAttachments';
import { useScreenAttach } from '../../../hooks/useScreenAttach';
import { useWorkspaceScreenShare } from '../../../hooks/useWorkspaceScreenShare';
import { screenShareControl } from '../../../hooks/useComposerScreenShare';
import { useComposerDrop } from '../../../hooks/useComposerDrop';
import { appendReference, type ComposerScope } from '../../../lib/composer-drop';
import { appendRestoredDraft } from '../../../lib/turn-stop';
import { useWorkspaceFolder } from '../workspace-folder-context';
import { useWorkspaceExplorer } from '../workspace-explorer-context';
import { useIsCompact } from '../../../hooks/useIsMobile';
import type { ChatMessage } from '../../../hooks/useChatSocket';
import { WORKSPACE_AGENT_TTS_SOURCE } from '../../../lib/tts-event-source';
import ChatMessageList from '../../chat/ChatMessageList';
import { RewindUndoBanner } from '../../chat/RewindUndoBanner';
import { Icon } from '../../ui/Icon';
import ChatComposer from '../../chat/ChatComposer';
import { useSlashMentions } from '../../../hooks/useSlashMentions';
import { resolveDropdownAction, type DropdownItem } from '../../../lib/slash-mentions';
import { useWorkspaceFileList } from '../../../hooks/useWorkspaceFileList';
import VoiceSettingsPanel from '../../VoiceSettingsPanel';
import ChatSurfaceHeader from '../../chat/shell/ChatSurfaceHeader';
import ComposerPickers from '../../chat/shell/ComposerPickers';
import ModelSheet from '../../chat/shell/ModelSheet';
import { useToast } from '../../../hooks/useToast';
import { WORKSPACE_AGENT_CAPS } from '../../../lib/chat-surface-model';
import AgentLaneExtras from './AgentLaneExtras';
import ChatHistoryPanel from '../../ChatHistoryPanel';
import { useWorkspaceSurface } from '../workspace-surface-context';
import { useModels } from '../../../hooks/useModels';
import SpawnedTaskChip from './SpawnedTaskChip';
import AgentTaskCard from './AgentTaskCard';
import ThreadReviewPane from './ThreadReviewPane';
import { useThreads, useThreadCommands } from '../../../hooks/useThreads';
import { useChatScroll } from '../../../hooks/useChatScroll';
import { useChatTts } from '../../../hooks/useChatTts';
import { useChatComposer } from '../../../hooks/useChatComposer';
import { useRewindUndo } from '../../../hooks/useRewindUndo';

/**
 * AgentLane -- the per-workspace agent chat surface. A smaller, workspace-scoped
 * sibling of ChatPanel: it wires useWorkspaceAgentSocket to the reusable chat
 * leaf components (ChatMessageList + ChatInputBar) and adds workspace chrome
 * (backend pill, context-level selector, reset, history) plus inline
 * spawned-task chips and a "Run as isolated task" composer toggle.
 *
 * The file rail, the Changes panel, the editor modal and the Ctrl+P palette are
 * NOT mounted here: they belong to the page's WorkspaceExplorer, shared with the
 * Terminal surface. This lane only drives them (header toggles, the dock).
 *
 * Scope: STT voice INPUT, image attachments, and TTS audio OUTPUT playback are
 * all wired. The TTS wiring mirrors ChatPanel exactly (decode worker + window
 * events + auto-start + turn-end auto-play + per-message play/stop), driven by
 * useWorkspaceAgentSocket's TTS surface.
 */

const TEXTAREA_MAX_HEIGHT = 96;

// Auto (null) -> On (true) -> Off (false) -> Auto. Same cycle the main chat's
// button walks; kept here rather than imported so the two surfaces do not
// couple through ChatPanel.
function nextFastOverride(current: boolean | null): boolean | null {
  if (current === null) return true;
  if (current === true) return false;
  return null;
}

// Thread statuses that still need the user's attention (review or in-flight).
const ACTIVE_THREAD_STATUSES = new Set([
  'queued', 'planning', 'awaiting_approval', 'running', 'needs_review', 'conflict',
]);

// Settled threads stay reachable for a week (CODE-18): their review shows the
// persisted mergedDiff. Before, a merged card vanished on reload and the diff
// was reachable only in the session that merged it.
const SETTLED_THREAD_STATUSES = new Set(['merged', 'done', 'failed', 'stopped']);
const SETTLED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const SETTLED_MAX = 5;

/**
 * Below this lane width the header folds the voice controls into its kebab and
 * the workspace extras go compact (Context into the More menu, Files/Changes
 * icon-only). Measured from the LANE, not the viewport (CODE-05): the review
 * pane, a docked chat panel or a 1024px window narrow the lane on a wide
 * screen, and the header used to clip Context, Files, Changes and the session
 * menu off its left edge. The wide set needs ~540px.
 */
const LANE_COLLAPSE_PX = 600;

/** True once the element is laid out narrower than `px`. */
function useNarrowerThan(ref: RefObject<HTMLElement | null>, px: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      // 0 = not laid out (display:none): keep the last answer.
      if (width > 0) setNarrow(width < px);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, px]);
  return narrow;
}

/** The palette shortcut as this platform writes it (CODE-21: Windows showed a Mac glyph). */
function paletteKeyLabel(): string {
  const platform = typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '';
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? '\u2318P' : 'Ctrl P';
}

// The hook tracks a 3-level context placeholder ('minimal'|'standard'|'full').
// The UI also offers 'none'; we keep it locally and only forward the levels the
// hook understands (mapping 'none' -> 'minimal' for the wire is the server's
// concern; here we still record the user's choice and pass it via opts).
type UiContextLevel = ContextLevel | 'none';

export default function AgentLane({ workspaceId, workspaceName }: {
  workspaceId: string;
  /** Labels this lane's header, so it cannot be mistaken for the main chat docked beside it (CODE-31). */
  workspaceName?: string;
}) {
  const isMobile = useIsCompact();
  const { showToast } = useToast();
  const laneRef = useRef<HTMLDivElement>(null);
  const laneNarrow = useNarrowerThan(laneRef, LANE_COLLAPSE_PX);
  const collapsed = isMobile || laneNarrow;
  // The header kebab's "Model" row opens this sheet; without it the row did
  // nothing on a phone and the model was unchangeable there.
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  // The settled window is measured from when the page opened (a render must not read the clock).
  const [openedAt] = useState(() => Date.now());

  const {
    messages,
    isConnected,
    isStreaming,
    isStopping,
    queuedIds,
    cancelQueued,
    editQueued,
    currentStreamText,
    liveActivity,
    agentPhase,
    phaseStartedAt,
    chatId,
    sendPrompt,
    abort,
    reset,
    openChat,
    rewindToMessage,
    undoRewind,
    forkFromMessage,
    onRewoundPromptRef,
    onRestoreDraftRef,
    chats,
    costTotal,
    isMerging,
    runAsTask,
    renameChat,
    pinChat,
    archiveChat,
    deleteChat,
    spawnedTasks,
    voiceSocket,
    setContextLevel,
    backend,
    model,
    fastOverride,
    fastGlobal,
    setFastOverride,
    setBackend,
    setModel,
    startTts,
    stopTts,
    speakMessage,
    onTurnEndRef,
    onAgentEndRef,
    ownTurn,
    isOwnTurn,
    onOwnTurnStartRef,
    setTtsAuto,
  } = useWorkspaceAgent();
  const { models } = useModels();
  // Live state for spin-off threads so the inline cards show status + diff.
  const { data: agentThreads = [] } = useThreads(workspaceId);
  const agentThreadCommands = useThreadCommands(workspaceId);

  const [input, setInput] = useState('');
  // Caret position + a dismissed flag drive the / @ command dropdown (reused
  // from the chat composer). Dismiss is non-destructive (does NOT clear input).
  const [cursor, setCursor] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [runAsIsolated, setRunAsIsolated] = useState(false);
  const [uiContextLevel, setUiContextLevel] = useState<UiContextLevel>('standard');
  const [historyOpen, setHistoryOpen] = useState(false);
  // The history pane lists this project's terminals too; a row (or + New
  // terminal) switches the page to its Terminal surface focused on that one.
  const { showTerminal } = useWorkspaceSurface();
  // The page's explorer: this lane's dock buttons drive it.
  const { changedCount, changesOpen, toggleChanges, openPalette } = useWorkspaceExplorer();

  // The thread whose review is on screen (calm redesign 2026-10-27): beside the
  // transcript on desktop, a pushed screen on a compact width. Derived from the
  // live thread poll, so a thread that disappears closes its review.
  const [reviewId, setReviewId] = useState<string | null>(null);
  const reviewThread = reviewId ? agentThreads.find((t) => t.id === reviewId) ?? null : null;
  const closeReview = useCallback(() => setReviewId(null), []);
  const toggleReview = (id: string) => {
    const opening = reviewId !== id;
    setReviewId(opening ? id : null);
    // One review pane beside the thread: the workspace Changes panel would be a
    // second right-hand column squeezing the transcript.
    if (opening && !isMobile && changesOpen) toggleChanges();
  };

  /**
   * The socket's AgentChatSummary in the shape ChatHistoryPanel reads.
   *
   * pinned/archived are REAL (agent-store). `title` is null for a chat that
   * still has the default title, and `preview` / `messageCount` come from the
   * server (workspace-agent-manager.js#listChats, CHAT-11), so an untitled chat
   * is named by its first message as in the main chat list.
   */
  const historyChats = useMemo(
    () => chats.map((c) => ({
      id: c.id,
      title: c.title,
      titleSource: 'placeholder',
      createdAt: c.updatedAt ?? 0,
      updatedAt: c.updatedAt ?? 0,
      pinned: !!c.pinned,
      archived: !!c.archived,
      parentChatId: null,
      parentMessageId: null,
      messageCount: c.messageCount,
      preview: c.preview,
    })),
    [chats],
  );

  // Workspace threads that need attention but the Agent did NOT spawn this session
  // (automation runs + prior tasks). Surfaced as cards so nothing is orphaned now
  // that the Threads tab is gone. Bounded + newest-first to avoid re-bloating.
  const otherActiveThreads = useMemo(() => {
    const spawnedIds = new Set(spawnedTasks.map((t) => t.id));
    return agentThreads
      .filter((t) => ACTIVE_THREAD_STATUSES.has(t.status) && !spawnedIds.has(t.id))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);
  }, [agentThreads, spawnedTasks]);

  const recentSettledThreads = useMemo(() => {
    const spawnedIds = new Set(spawnedTasks.map((t) => t.id));
    const since = openedAt - SETTLED_WINDOW_MS;
    const endedAt = (t: { endedAt: string | null; createdAt: string }) => new Date(t.endedAt ?? t.createdAt).getTime();
    return agentThreads
      .filter((t) => SETTLED_THREAD_STATUSES.has(t.status) && !spawnedIds.has(t.id) && endedAt(t) >= since)
      .sort((a, b) => endedAt(b) - endedAt(a))
      .slice(0, SETTLED_MAX);
  }, [agentThreads, spawnedTasks, openedAt]);

  // Stick-to-bottom, shared with ChatPanel and AgentDock.
  const { messagesEndRef, messagesContainerRef, onScroll, markSent } = useChatScroll({
    messages, streamText: currentStreamText,
  });
  // Workspace files power `@file:`; fetched lazily once an `@` is present.
  const fileList = useWorkspaceFileList(workspaceId, input.includes('@'));
  const { parseResult, items: dropdownItems } = useSlashMentions(input, cursor, { files: fileList });
  const dropdownVisible = parseResult.active && !slashDismissed && dropdownItems.length > 0;

  const {
    attachments,
    addFiles,
    addImage,
    removeAttachment,
    clearAll: clearAttachments,
    getProcessedData,
    hasAttachments,
  } = useAttachments();

  // One screenshot into the same attachment chips the paperclip fills.
  // `undefined` where the platform cannot capture a screen, which is what
  // hides the button on a phone rather than letting it fail.
  const onScreenCapture = useScreenAttach(addImage);
  // The workspace's ONE share, owned by WorkspaceAgentProvider above the
  // surface switcher, so it survives Agent <-> Threads <-> Terminal.
  const screenShare = useWorkspaceScreenShare();
  // Named on its own so handleSend can list the FUNCTION in its deps rather
  // than the whole share object. It is deliberately a fresh function every
  // render (see useComposerScreenShare#takeFrames), which is what stops a send
  // handler holding a copy that reads `active: false` and drops the frames.
  const takeShareFrames = screenShare?.takeFrames;

  // The folder selected in the page's file rail is where a dropped OS file is
  // saved; the rail sets it, this composer reads it (see workspace-folder-context).
  const { selectedDir } = useWorkspaceFolder();
  const composerScope = useMemo<ComposerScope>(
    () => ({ kind: 'workspace', workspaceId }),
    [workspaceId],
  );
  const drop = useComposerDrop({
    scope: composerScope,
    selectedDir,
    onInsertReference: (reference) => setInput((prev) => appendReference(prev, reference)),
    onInlineImages: addFiles,
  });

  // Composer refs + handlers, shared with ChatPanel and AgentDock. Placed after
  // `drop` because the paperclip and a drop must take the same path.
  const {
    textareaRef, fileInputRef, inputAreaRef, dropdownRef,
    onInputChange: handleInputChange, onKeyDown: handleKeyDown,
    onFilePick: handleFilePick, onFileInputChange: handleFileInputChange,
    onVoiceTextUpdate: handleVoiceTextUpdate,
    focus: focusComposer,
  } = useChatComposer({
    input, setInput, setCursor,
    onSend: () => handleSend(),
    onAbort: abort,
    isStreaming,
    acceptFiles: drop.acceptFiles,
    onTextChanged: () => setSlashDismissed(false),
    focusOnQuickPrompt: true,
  });

  // --- TTS audio output: the shared hook, one copy with ChatPanel ---
  const tts = useChatTts({
    source: WORKSPACE_AGENT_TTS_SOURCE,
    socket: {
      isConnected, startTts, stopTts, speakMessage, setTtsAuto,
      onTurnEndRef, onAgentEndRef, ownTurn, isOwnTurn, onOwnTurnStartRef,
    },
    messages,
  });
  // ONE panel for every voice setting, opened from the lane header and from the
  // mic gear in the composer.
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);


  // --- Auto-resize textarea ---
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, TEXTAREA_MAX_HEIGHT) + 'px';
  }, [input, textareaRef]);

  const handleContextLevelChange = useCallback(
    (level: UiContextLevel) => {
      setUiContextLevel(level);
      // Always forward to the server (it validates + applies 'none' too, yielding
      // an empty context prefix). The hook's contextLevel includes 'none'.
      setContextLevel(level);
    },
    [setContextLevel]
  );

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text && !hasAttachments) return;

    // Warm up AudioContext during this user gesture so TTS auto-play works later.
    tts.warmUpForSend();

    const { images: attachedImages, textParts } = getProcessedData();
    // Held frames from the workspace's live share. `[]` when none is running.
    const images = [...attachedImages, ...(takeShareFrames?.() ?? [])];

    let finalText = text;
    if (textParts.length > 0) {
      const docSection = textParts.join('\n\n');
      finalText = finalText ? `${finalText}\n\n${docSection}` : docSection;
    }
    if (!finalText && images.length > 0) {
      finalText = 'Please analyze the attached image(s).';
    }

    if (runAsIsolated) {
      // A thread spawn carries text only. Say so and keep the draft, rather
      // than send the words and silently drop the pictures (CODE-28).
      if (images.length > 0) {
        showToast('error', 'An isolated task takes text only: remove the images, or turn off "Run as isolated task".');
        return;
      }
      runAsTask({ prompt: finalText, mode: 'worktree' });
      // One message per toggle: the next one goes to the agent again (CODE-28).
      setRunAsIsolated(false);
    } else {
      const opts: Record<string, unknown> = { contextLevel: uiContextLevel };
      // Refused = the socket is not open (a chat switch, a phone waking): keep
      // the draft and attachments rather than lose words shown as sent.
      if (!sendPrompt(finalText, images.length > 0 ? images : undefined, opts)) return;
    }

    setInput('');
    clearAttachments();
    markSent();
  }, [
    takeShareFrames,
    input,
    hasAttachments,
    getProcessedData,
    runAsIsolated,
    runAsTask,
    sendPrompt,
    uiContextLevel,
    clearAttachments,
    tts,
    markSent,
    showToast,
  ]);

  const handleDropdownSelect = useCallback((item: DropdownItem) => {
    const result = resolveDropdownAction(item.action, input, cursor, parseResult.triggerStart);
    if (result) {
      setInput(result.newInput);
      setCursor(result.newCursor);
    } else {
      // resolveDropdownAction returns null only for send_ws actions. /clear ->
      // reset the agent session; /agent (agent switching) isn't supported here.
      // Either way clear the trigger text so the dropdown doesn't loop open.
      if (item.action.type === 'send_ws' && item.action.msgType === 'new_session') reset();
      setInput('');
      setCursor(0);
    }
    setSlashDismissed(false);
    focusComposer();
  }, [input, cursor, parseResult.triggerStart, reset, focusComposer]);

  // --- Voice input handlers (mirror ChatPanel) ---
  const handleVoiceAutoSend = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      tts.warmUpForSend();
      if (runAsIsolated) {
        runAsTask({ prompt: trimmed, mode: 'worktree' });
        setRunAsIsolated(false);
      } else {
        // Refused: the dictated words go into the composer, never into the void.
        if (!sendPrompt(trimmed, undefined, { contextLevel: uiContextLevel })) {
          setInput((prev) => (prev ? `${prev} ${trimmed}` : trimmed));
          return;
        }
      }
      markSent();
    },
    [runAsIsolated, runAsTask, sendPrompt, uiContextLevel, tts, markSent]
  );

  // After a rewind the server returns the rewound prompt; drop it back into the
  // composer (edit-and-resend), focus, and offer Undo (restores it in this chat).
  const { rewindUndo, show: showRewindUndo, clear: clearRewindUndo } = useRewindUndo();
  useEffect(() => {
    onRewoundPromptRef.current = (prompt: string) => {
      setInput(prompt);
      showRewindUndo(prompt);
      focusComposer();
    };
    return () => { onRewoundPromptRef.current = null; };
  }, [onRewoundPromptRef, focusComposer, showRewindUndo]);

  // A stop returns the words of prompts the agent never read: appended, so
  // anything already typed survives.
  // The slot is shared with AgentDock (one socket): the last view mounted owns
  // it, and a view clears it only while it is still the owner.
  useEffect(() => {
    const restore = (text: string) => {
      setInput((prev) => appendRestoredDraft(prev, text));
      focusComposer();
    };
    onRestoreDraftRef.current = restore;
    return () => { if (onRestoreDraftRef.current === restore) onRestoreDraftRef.current = null; };
  }, [onRestoreDraftRef, focusComposer]);


  // Always-visible file + changes access that never scrolls away. Cmd/Ctrl+P
  // opens the same file palette.
  const dock = (
    <>
      {changedCount > 0 && (
        <button
          type="button"
          onClick={toggleChanges}
          title="Review changes"
          aria-label={`Review changes (${changedCount})`}
          className="relative inline-flex items-center gap-1.5 h-8 coarse:h-11 px-2.5 coarse:px-3 rounded-full border border-line bg-surface text-cap text-fg-2 hover:text-fg hover:bg-surface-2 before:absolute before:content-[''] before:-inset-px transition-press duration-100 active:scale-[0.97]"
        >
          <Icon icon={GitCompare} size="sm" />
          <span className="font-mono tabular-nums">{changedCount}</span>
        </button>
      )}
      <button
        type="button"
        onClick={openPalette}
        title="Find files (Ctrl/Cmd+P)"
        className="relative inline-flex items-center gap-1.5 h-8 coarse:h-11 pl-2.5 pr-2 coarse:px-3 rounded-full border border-line bg-surface text-cap font-medium text-fg-2 hover:text-fg hover:bg-surface-2 before:absolute before:content-[''] before:-inset-px transition-press duration-100 active:scale-[0.97]"
      >
        <Icon icon={Search} size="sm" />
        Files
        <kbd className="ml-0.5 inline-flex coarse:hidden items-center px-1 rounded border border-line text-micro font-mono text-fg-muted whitespace-nowrap">{paletteKeyLabel()}</kbd>
      </button>
    </>
  );

  return (
    <div className="flex h-full min-h-0 bg-bg">
      <div ref={laneRef} className="flex flex-col flex-1 min-w-0 min-h-0">
      <ChatSurfaceHeader
        caps={WORKSPACE_AGENT_CAPS}
        isMobile={isMobile}
        showCollapsed={collapsed}
        title={workspaceName ? `${workspaceName} agent` : undefined}
        pickersInComposer
        onOpenMobileModelPicker={() => setModelSheetOpen(true)}
        isConnected={isConnected}
        backend={backend}
        onBackendChange={setBackend}
        chatModel={model}
        models={models}
        onChangeModel={setModel}
        ttsEnabled={tts.enabled}
        ttsIsPlaying={tts.isPlaying}
        ttsSpeaking={tts.speaking}
        hasAssistantMessage={tts.hasAssistantMessage}
        onOpenVoiceSettings={() => setShowVoiceSettings(true)}
        onToggleVoiceEnabled={() => tts.setEnabled(!tts.enabled)}
        autoPlayEnabled={tts.autoPlay}
        deviceNamed={tts.deviceNamed}
        onToggleAutoPlay={() => tts.setAutoPlay(!tts.autoPlay)}
        onStopMessage={tts.stopMessage}
        onPlayLastMessage={tts.playLastMessage}
        chimeEnabled={tts.chimeEnabled}
        onToggleChime={tts.toggleChime}
        historyOpen={historyOpen}
        onToggleHistory={() => setHistoryOpen((v) => !v)}
        fastOverride={fastOverride}
        fastGlobal={fastGlobal}
        onCycleFast={() => setFastOverride(nextFastOverride(fastOverride))}
        onNewSession={reset}
        headerExtras={
          <AgentLaneExtras
            compact={collapsed}
            contextLevel={uiContextLevel}
            onContextLevelChange={handleContextLevelChange}
            cost={costTotal}
            chats={chats}
            activeChatId={chatId}
            onOpenChat={openChat}
            onReset={reset}
          />
        }
      />

      <div className="flex flex-1 min-h-0">
      <ChatHistoryPanel
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        chatListVersion={0}
        currentChatId={chatId}
        onOpenChat={openChat}
        onNewSession={reset}
        storageScope="workspace-agent"
        chats={historyChats}
        rowActions={{ rename: true, pin: true, archive: true, delete: true }}
        onRename={renameChat}
        onSetPinned={pinChat}
        onSetArchived={archiveChat}
        onDelete={deleteChat}
        terminals={{ workspaceId, onOpen: showTerminal }}
      />

      {/* Transcript + a floating "Command Dock" anchored to its bottom-right
          (Variation B): always-visible file + changes access that never scrolls
          away. Cmd/Ctrl+P opens the same file palette. */}
      {/* min-w-0: a wide markdown table in the transcript otherwise floors this
          flex item at its min-content (412px in a 331px lane at 375), and the
          lane scrolled sideways, clipping every message. */}
      <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
        {rewindUndo && (
          <RewindUndoBanner preview={rewindUndo.preview} onUndo={() => { undoRewind(); clearRewindUndo(); }} />
        )}
        <ChatMessageList
          messages={messages}
          isStreaming={isStreaming}
          currentStreamText={currentStreamText}
          liveActivity={liveActivity}
          agentPhase={agentPhase}
          phaseStartedAt={phaseStartedAt}
          messagesContainerRef={messagesContainerRef}
          messagesEndRef={messagesEndRef}
          onScroll={onScroll}
          onPlayMessage={tts.enabled ? (tts.playMessage as (m: ChatMessage) => void) : undefined}
          onStopMessage={tts.enabled ? tts.stopMessage : undefined}
          playingMessageId={tts.enabled ? tts.playingMessageId : null}
          onAbort={abort}
          // Hide the rewind affordance mid-stream: tearing the session down while
          // a turn is in flight would drop the in-flight response. Abort first.
          // Fork too: mid-turn it would copy a prompt without its reply.
          onRewindToMessage={isStreaming ? undefined : rewindToMessage}
          onForkFromMessage={isStreaming ? undefined : forkFromMessage}
          queuedIds={queuedIds}
          onRemoveQueued={cancelQueued}
          onEditQueued={editQueued}
        />
        {/* With a mouse the dock floats over the transcript's corner. On a
            compact width it would cover the last message's own controls, so it
            sits in the composer's toolbar row instead (below). */}
        {!isMobile && (
          <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5">
            {dock}
          </div>
        )}
      </div>
      </div>

      {/* Inline spin-off task cards, just above the composer. Once the live
          thread appears in the 5s poll, the read-only chip upgrades to a full
          expandable card (diff + Merge/Steer/Stop via ThreadDiffView). */}
      {spawnedTasks.length > 0 && (
        <div className="px-3 pt-2 space-y-1.5 shrink-0">
          {spawnedTasks.map((task) => {
            const liveThread = agentThreads.find((t) => t.id === task.id);
            return liveThread ? (
              <AgentTaskCard key={task.id} thread={liveThread} selected={reviewId === liveThread.id} onSelect={() => toggleReview(liveThread.id)} />
            ) : (
              <SpawnedTaskChip key={task.id} task={task} />
            );
          })}
        </div>
      )}

      {/* Other active/needs-review workspace tasks the Agent didn't spawn this
          session (automations + prior runs) -- surfaced here so they aren't
          orphaned now that the Threads tab is gone. */}
      {otherActiveThreads.length > 0 && (
        <div className="px-3 pt-2 space-y-1.5 shrink-0">
          <div className="px-0.5 text-cap font-semibold text-fg-2">
            Tasks needing review
          </div>
          {otherActiveThreads.map((thread) => (
            <AgentTaskCard
              key={thread.id}
              thread={thread}
              selected={reviewId === thread.id}
              onSelect={() => toggleReview(thread.id)}
              badge={thread.source === 'automation' ? 'auto' : undefined}
 />
 ))}
 </div>
 )}

 {recentSettledThreads.length > 0 && (
 <div className="px-3 pt-2 space-y-1.5 shrink-0">
 <button
 type="button"
 onClick={() => setSettledOpen((v) => !v)}
 aria-expanded={settledOpen}
 className="inline-flex items-center gap-1 px-0.5 coarse:min-h-11 text-cap font-semibold text-fg-2 hover:text-fg"
 >
 Recently finished ({recentSettledThreads.length})
 <Icon icon={ChevronDown} size="xs" className={settledOpen ? 'rotate-180' : ''} />
 </button>
 {settledOpen && recentSettledThreads.map((thread) => (
 <AgentTaskCard
 key={thread.id}
 thread={thread}
 selected={reviewId === thread.id}
 onSelect={() => toggleReview(thread.id)}
 badge={thread.source === 'automation' ? 'auto' : undefined}
 />
 ))}
 </div>
 )}

 {/* Collision guard (M7): a spin-off task is merging into the workspace.
 Prompts sent now are queued server-side and fire when it clears. */}
 {isMerging && (
 <div className="mx-3 mt-2 shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-surface-2 text-cap text-fg-2">
 <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-fg-muted" />
 Workspace busy -- merging a task. Your next message will send automatically.
 </div>
 )}

 {/* Composer: reused ChatInputBar (via ChatComposer, which adds the / @
 command dropdown) + a "Run as isolated task" toggle. */}
 <ChatComposer
 inputAreaRef={inputAreaRef}
 dropdownRef={dropdownRef}
 dropdownItems={dropdownItems}
 dropdownVisible={dropdownVisible}
 onDropdownSelect={handleDropdownSelect}
 onDropdownDismiss={() => setSlashDismissed(true)}
 input={input}
 isConnected={isConnected}
 isStreaming={isStreaming}
 isStopping={isStopping}
 isMobile={isMobile}
 hasAttachments={hasAttachments}
 attachments={attachments}
 isDragOver={drop.isDragOver}
 textareaRef={textareaRef}
 fileInputRef={fileInputRef}
 onInputChange={handleInputChange}
 onKeyDown={handleKeyDown}
 onPaste={drop.onPaste}
 onSend={handleSend}
 onAbort={abort}
 onFilePick={handleFilePick}
 onScreenCapture={onScreenCapture}
 screenShare={screenShareControl(screenShare)}
 onFileInputChange={handleFileInputChange}
 onRemoveAttachment={removeAttachment}
 onDragOver={drop.onDragOver}
 onDragLeave={drop.onDragLeave}
 onDrop={drop.onDrop}
 onVoiceTextUpdate={handleVoiceTextUpdate}
 onVoiceAutoSend={handleVoiceAutoSend}
 serverStt={voiceSocket}
 onOpenVoiceSettings={() => setShowVoiceSettings(true)}
 tools={
 // The harness, model and Fast live in the composer toolbar, as on the
 // main chat (calm redesign). In the header the "Fast: Auto" pill wrapped
 // and the row clipped from the left (CODE-05, CODE-20).
 <ComposerPickers
 caps={WORKSPACE_AGENT_CAPS}
 isMobile={isMobile}
 backend={backend}
 onBackendChange={setBackend}
 fastOverride={fastOverride}
 fastGlobal={fastGlobal}
 onCycleFast={() => setFastOverride(nextFastOverride(fastOverride))}
 chatModel={model}
 models={models}
 onChangeModel={setModel}
 />
 }
 >
 <div className="flex items-center gap-2 mb-1.5 min-w-0">
 <button
 type="button"
 onClick={() => setRunAsIsolated((v) => !v)}
 aria-pressed={runAsIsolated}
            className={`relative shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-cap whitespace-nowrap border before:absolute before:content-[''] before:-inset-px coarse:min-h-11 transition-press duration-100 active:scale-[0.97] ${
 runAsIsolated
 ? 'border-line-strong text-fg bg-surface-2'
                : 'border-transparent text-fg-2 hover:bg-surface-2 hover:text-fg'
            }`}
            title="Run this instruction as an isolated worktree task instead of inline"
          >
            <Icon icon={GitBranch} size="sm" />
            Run as isolated task
          </button>
          {runAsIsolated && (
            <span className="min-w-0 truncate text-mini text-fg-muted" title="Send delegates this one message to an isolated worktree thread.">
              Next send runs in a worktree.
            </span>
          )}
          {isMobile && <div className="ml-auto shrink-0 flex items-center gap-2">{dock}</div>}
        </div>
      </ChatComposer>
      </div>

      {/* The selected thread's review: beside the whole lane column on desktop,
          a pushed screen (fixed) on a compact width. */}
      {reviewThread && (
        <ThreadReviewPane
          key={reviewThread.id}
          wsId={workspaceId}
          thread={reviewThread}
          commands={agentThreadCommands}
          compact={isMobile}
          onClose={closeReview}
        />
      )}

      {/* The model sheet the header kebab's "Model" row opens (collapsed header).
          The one sheet every chat surface shares; on a phone it is the only
          way to the model, as in the agent view (CHAT-20). */}
      {modelSheetOpen && (
        <ModelSheet
          claudeCode={backend === 'claude-code'}
          value={model}
          onChange={setModel}
          models={models}
          onClose={() => setModelSheetOpen(false)}
        />
      )}

      {/* The one Voice settings panel: input, wake word and output */}
      <VoiceSettingsPanel
        isOpen={showVoiceSettings}
        onClose={() => setShowVoiceSettings(false)}
        onTestVoice={tts.testVoice}
        onOutputChange={tts.onVoiceOutputChange}
      />
    </div>
  );
}
