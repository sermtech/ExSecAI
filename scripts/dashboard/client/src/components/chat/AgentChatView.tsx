import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useWorkspaceAgentSocket, type AgentBackendName } from '../../hooks/useWorkspaceAgentSocket';
import { useModels } from '../../hooks/useModels';
import { useAttachments } from '../../hooks/useAttachments';
import { useComposerDrop } from '../../hooks/useComposerDrop';
import { appendReference, type ComposerScope } from '../../lib/composer-drop';
import { appendRestoredDraft } from '../../lib/turn-stop';
import { useChatScroll } from '../../hooks/useChatScroll';
import { useChatTts } from '../../hooks/useChatTts';
import { useChatComposer } from '../../hooks/useChatComposer';
import { useRewindUndo } from '../../hooks/useRewindUndo';
import { useComposerSeed, useComposerPreview, useSpokenComposerInsert } from '../../hooks/useComposerSeed';
import { CHAT_WINDOW_AGENT_TTS_SOURCE, type TtsEventSource } from '../../lib/tts-event-source';
import { CHAT_WINDOW_AGENT_CAPS } from '../../lib/chat-surface-model';
import type { PanelMode } from '../../hooks/usePanelLayout';
import type { ContinuedFrom } from '../../hooks/useChatSocket';
import ChatSurfaceHeader, { type ChatSurfaceHeaderProps } from './shell/ChatSurfaceHeader';
import type { WindowControlsProps } from './WindowControls';
import ChatMessageList from './ChatMessageList';
import { RewindUndoBanner } from './RewindUndoBanner';
import ChatComposer from './ChatComposer';
import ComposerPickers from './shell/ComposerPickers';
import ModelSheet from './shell/ModelSheet';
import { usePiDefaultModel } from './shell/usePiDefaultModel';
import { chatIdentity } from './nav/nav-model';
import VoiceSettingsPanel from '../VoiceSettingsPanel';
import EmptyChatSuggestions from './EmptyChatSuggestions';
import type { ThreadDiff } from '../../lib/types/thread';
import type { SwipeDir } from '../../lib/swipe';

/**
 * A rostered agent's conversation rendered in the MAIN chat window -- the view
 * the header's switcher (or a spoken address, which moves the view to the
 * agent it landed on) puts on screen. Composed from the same shell pieces
 * AgentLane proves out: ChatSurfaceHeader, ChatMessageList, ChatComposer,
 * useChatTts / useChatScroll / useChatComposer.
 *
 * ITS SOCKET IS ITS OWN `useWorkspaceAgentSocket` INSTANCE, never the mission
 * page's provider. `onTurnEndRef` / `onAgentEndRef` are single mutable ref
 * slots per socket, so sharing AgentLane's socket would let this view's
 * useChatTts silently steal AgentLane's subscription. Two sockets to one
 * workspace is legal (the manager keeps a Set of subscribers per workspace),
 * and a socket opened late recovers the full conversation via agent_history.
 *
 * It also rides its OWN TTS source tag (CHAT_WINDOW_AGENT_TTS_SOURCE): the
 * workspace tag is per surface, not per socket, and ChatPanel can be open on
 * the mission page -- two consumers on one tag would each enqueue the other's
 * PCM and play every answer twice.
 *
 * ONE CHAT PER VIEW (2026-09-27, the three-pane panel). The socket is BOUND to
 * `chatId` (`&chat=`): this view IS that chat. Anything that makes a new chat
 * from here -- New chat, a backend switch on a used chat, a fork -- arrives as
 * `chat_created` and is handed to `onChatCreated` (the panel opens it as a new
 * tab); deleting this chat arrives as `chat_deleted` (the panel closes the tab).
 * The panel mounts ONLY the active tab's view, and the server keeps a turn
 * running with no socket attached, so a background chat needs no view here;
 * returning to a running chat re-seeds the answer from agent_history.streamText.
 *
 * History, Files, Changes and Agents are the PANEL's panes now (navigator on
 * the left, explorer on the right); this view lifts its live diff to the panel
 * via `onChangesChange` and reports list changes via `onChatListChanged`.
 */
export interface AgentChatViewProps {
  workspaceId: string;
  /** The chat this view shows; the socket is bound to it. */
  chatId: string;
  /** A new chat was made from this one (bound socket's chat_created); `continuedFrom`
   *  when a harness switch continued this chat there (chat UX plan E). */
  onChatCreated?: (chatId: string, backend: AgentBackendName | null, continuedFrom?: ContinuedFrom) => void;
  /** This chat was deleted (bound socket's chat_deleted). */
  onChatDeleted?: (chatId: string) => void;
  /** The header's New session was pressed on this chat (before the new chat is
   *  made); the panel offers to discard this one. */
  onNewSession?: () => void;
  /**
   * The unsent draft ChatPanel remembered for this tab (text only --
   * attachments are dropped, see the panel's drafts Map). ChatPanel owns the
   * Map because this view is UNMOUNTED on a tab switch (`AgentChatView` is
   * ONLY the active tab's, see components/chat/AGENTS.md), so a draft held in
   * this component's own state would be lost the instant the tab is left.
   */
  initialDraft?: string;
  /** Fires on every composer keystroke, so the panel's Map stays current. */
  onDraftChange?: (text: string) => void;
  /**
   * A prompt the panel queued for THIS chat (the Prompts page's Run, routed
   * here). Sent once the socket's history snapshot has landed -- the snapshot
   * replaces the message list, so an earlier send would vanish from the
   * screen. A refused send leaves the words in the composer. Either way
   * `onPendingSendDone(id)` releases it, so a remount never sends it twice.
   */
  pendingSend?: { id: number; text: string } | null;
  onPendingSendDone?: (id: number) => void;
  /** The workspace's live diff, pushed after each turn (null until the first). */
  onChangesChange?: (changes: ThreadDiff | null) => void;
  /** The socket delivered a fresh chats[] (a rename, a new chat, a switch). */
  onChatListChanged?: () => void;
  /** The header's history button toggles the panel's navigator pane. */
  historyOpen?: boolean;
  onToggleHistory?: () => void;
  /** This chat's own name and its project's, for the header (it carries no
   *  tab pair of its own to say which chat is open otherwise). */
  title?: string;
  subtitle?: string;
  isMobile: boolean;
  showCollapsed: boolean;
  // Panel-level chrome, forwarded from ChatPanel: this view REPLACES the main
  // header while displayed, so it has to carry the panel's own controls.
  panelMode?: PanelMode;
  onHeaderPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: () => void;
  onToggleFullscreen?: () => void;
  onToggleMode?: () => void;
  onClose?: () => void;
  widthPresets?: ChatSurfaceHeaderProps['widthPresets'];
  /** A phone's header title opens the panel's open-chats sheet (it has no tab
   *  strip, CHAT-03). Absent: the title is plain text. */
  onOpenTabs?: () => void;
  /** A phone's sideways swipe on the header: the next / previous open chat (ChatPanel). */
  onHeaderSwipe?: (dir: SwipeDir) => void;
  /** Desktop: the header title opens this as the Open chats menu (calm D11),
   *  with `titleNews` other open chats marked as having news. */
  openChatsMenu?: (close: () => void) => ReactNode;
  titleNews?: number;
  /** The panel's window controls, ending this header row when docked or
   *  floating (calm D11); full screen keeps them on its tab strip. */
  windowControls?: WindowControlsProps;
  /** The panel's explorer pane: a kebab row, and inline when `filesInline`. */
  onToggleFiles?: () => void;
  filesOpen?: boolean;
  filesInline?: boolean;
  /** The view switcher, injected by ChatPanel so both headers share one. */
  headerExtras?: ReactNode;
  /** Collapsed-mode overflow rows (the switcher's menu form), same source. */
  overflowExtras?: (close: () => void) => ReactNode;
  /** A person sees this view (panel open on it, page visible): its answers end read. */
  watching: boolean;
  /** The pane BESIDE the focused one in a split (docs/plans/2026-10-30-chat-split-view.md):
   *  readable and typeable, but no mic, no auto read-aloud and no dictation --
   *  voice follows focus. Default false. */
  passive?: boolean;
  /** The read-aloud channel. ChatPanel gives the two views of a split different
   *  ones for their whole life. Default CHAT_WINDOW_AGENT_TTS_SOURCE. */
  ttsSource?: TtsEventSource;
}

export default function AgentChatView({
  workspaceId,
  chatId: boundChatId,
  onChatCreated,
  onChatDeleted,
  onNewSession,
  onChangesChange,
  onChatListChanged,
  initialDraft,
  onDraftChange,
  pendingSend,
  onPendingSendDone,
  historyOpen,
  onToggleHistory,
  title,
  subtitle,
  isMobile,
  showCollapsed,
  panelMode,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onToggleFullscreen,
  onToggleMode,
  onClose,
  widthPresets,
  onOpenTabs,
  onHeaderSwipe,
  openChatsMenu,
  titleNews,
  windowControls,
  onToggleFiles,
  filesOpen,
  filesInline,
  headerExtras,
  overflowExtras,
  watching,
  passive = false,
  ttsSource = CHAT_WINDOW_AGENT_TTS_SOURCE,
}: AgentChatViewProps) {
  const socket = useWorkspaceAgentSocket(workspaceId, {
    ttsSource,
    chatId: boundChatId,
    watching,
    onChatCreated,
    onChatDeleted,
  });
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
    sendPrompt,
    abort,
    reset,
    rewindToMessage,
    undoRewind,
    forkFromMessage,
    onRewoundPromptRef,
    onRestoreDraftRef,
    chats,
    changes,
    voiceSocket,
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
    historyLoaded,
  } = socket;

  const { models } = useModels();
  // What this chat's pi lane runs with no model of its own (chat UX F).
  const defaultModelSpec = usePiDefaultModel();
  // Seeded from the panel's remembered draft for this tab -- this component
  // is unmounted on a tab switch, so ChatPanel's Map is the only thing that
  // survives one, and `initialDraft` is only ever read on THIS mount (a new
  // mount is a new chat/tab, keyed by the panel).
  const [input, setInput] = useState(initialDraft ?? '');
  const [cursor, setCursor] = useState(0);

  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [showModelSheet, setShowModelSheet] = useState(false);

  // Lift the live diff and list changes to the panel, which owns the panes.
  useEffect(() => { onChangesChange?.(changes); }, [changes, onChangesChange]);
  useEffect(() => { onChatListChanged?.(); }, [chats, onChatListChanged]);
  // Report every keystroke so the panel's Map has the latest text before this
  // view unmounts; `handleSend` clears `input`, which reports '' here too, so
  // a sent turn drops its own draft with no extra bookkeeping.
  useEffect(() => { onDraftChange?.(input); }, [input, onDraftChange]);

  const { messagesEndRef, messagesContainerRef, onScroll, markSent } = useChatScroll({
    messages,
    streamText: currentStreamText,
  });

  const {
    attachments,
    addFiles,
    removeAttachment,
    clearAll: clearAttachments,
    getProcessedData,
    hasAttachments,
  } = useAttachments();

  // A dropped file lands in THIS workspace's directory, same rule as AgentLane.
  const composerScope = useMemo<ComposerScope>(
    () => ({ kind: 'workspace', workspaceId }),
    [workspaceId],
  );
  const drop = useComposerDrop({
    scope: composerScope,
    onInsertReference: (reference) => setInput((prev) => appendReference(prev, reference)),
    onInlineImages: addFiles,
  });

  const {
    textareaRef, fileInputRef, inputAreaRef, dropdownRef,
    onInputChange: handleInputChange, onKeyDown: handleKeyDown,
    onFilePick: handleFilePick, onFileInputChange: handleFileInputChange,
    onVoiceTextUpdate: handleVoiceTextUpdate, onQuickPrompt: handleQuickPrompt,
    focus: focusComposer,
  } = useChatComposer({
    input, setInput, setCursor,
    onSend: () => handleSend(),
    onAbort: abort,
    isStreaming,
    acceptFiles: drop.acceptFiles,
  });
  // The slash/mention dropdown is inert here: the cursor state exists only to
  // satisfy the composer hook's contract. Referenced so it is not "unused".
  void cursor;

  // Offer this composer as the destination for spoken text while this agent is
  // the displayed view. Until this existed the agent view had NO seed seam at
  // all -- only ChatPanel did -- so a dictate turn taken while looking at an
  // agent would have had to land in a composer behind a hidden panel.
  //
  // BELOW useChatComposer because it takes that hook's textareaRef: the appender
  // splices at the live caret when the composer has focus, reading
  // `selectionStart` off the DOM rather than the `cursor` state above -- which
  // is exactly the stale value this file already notes is decorative here.
  const appendSpokenText = useSpokenComposerInsert(textareaRef, setInput);
  // A passive pane registers nothing: it may share this workspace key with the
  // focused pane, and the later registration would take the dictation.
  useComposerSeed(passive ? null : workspaceId, appendSpokenText);
  // The live words a wake turn or desk dictation is hearing for this chat.
  const remotePreview = useComposerPreview(passive ? null : workspaceId, textareaRef);

  // Own useChatTts on the OWN tag -- the displayed surface speaks its own
  // replies, which is what makes a non-displayed agent's reply a cue + badge
  // instead (design E.2).
  const tts = useChatTts({
    source: ttsSource,
    displayed: !passive,
    socket: {
      isConnected, startTts, stopTts, speakMessage, setTtsAuto,
      onTurnEndRef, onAgentEndRef, ownTurn, isOwnTurn, onOwnTurnStartRef,
    },
    messages,
  });

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text && !hasAttachments) return;
    tts.warmUpForSend();

    const { images, textParts } = getProcessedData();
    let finalText = text;
    if (textParts.length > 0) {
      const docSection = textParts.join('\n\n');
      finalText = finalText ? `${finalText}\n\n${docSection}` : docSection;
    }
    if (!finalText && images.length > 0) {
      finalText = 'Please analyze the attached image(s).';
    }

    // Same default context level the lane sends; the mission page's selector
    // is workspace chrome and stays there.
    // Refused = the socket is not open (a chat switch, a phone waking): keep
    // the draft and attachments rather than lose words shown as sent.
    if (!sendPrompt(finalText, images.length > 0 ? images : undefined, { contextLevel: 'standard' })) return;
    setInput('');
    clearAttachments();
    markSent();
  }, [input, hasAttachments, getProcessedData, sendPrompt, clearAttachments, tts, markSent]);

  const handleVoiceAutoSend = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    tts.warmUpForSend();
    // Refused: the dictated words go into the composer, never into the void.
    if (!sendPrompt(trimmed, undefined, { contextLevel: 'standard' })) {
      setInput((prev) => (prev ? `${prev} ${trimmed}` : trimmed));
      return;
    }
    markSent();
  }, [sendPrompt, tts, markSent]);

  // The panel's queued prompt goes out once the history snapshot is in. The
  // composer write is the REFUSED path only (socket dropped between the
  // snapshot and now): the words must land somewhere visible, and this event
  // arrives from outside the view, so there is no handler to do it in.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!pendingSend || !historyLoaded) return;
    if (sendPrompt(pendingSend.text, undefined, { contextLevel: 'standard' })) markSent();
    else setInput((prev) => (prev ? `${prev}\n\n---\n\n${pendingSend.text}` : pendingSend.text));
    onPendingSendDone?.(pendingSend.id);
  }, [pendingSend, historyLoaded, sendPrompt, markSent, onPendingSendDone]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A rewind refills this composer and offers Undo, exactly as it does on the lane.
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
  useEffect(() => {
    onRestoreDraftRef.current = (text: string) => {
      setInput((prev) => appendRestoredDraft(prev, text));
      focusComposer();
    };
    return () => { onRestoreDraftRef.current = null; };
  }, [onRestoreDraftRef, focusComposer]);

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <ChatSurfaceHeader
        caps={CHAT_WINDOW_AGENT_CAPS}
        onSwipe={onHeaderSwipe}
        headerExtras={headerExtras}
        overflowExtras={overflowExtras}
        panelMode={panelMode}
        isMobile={isMobile}
        showCollapsed={showCollapsed}
        onHeaderPointerDown={onHeaderPointerDown}
        onHeaderDoubleClick={onHeaderDoubleClick}
        title={title}
        subtitle={subtitle}
        titleButton={onOpenTabs || openChatsMenu
          ? {
              title: title ?? 'Chat',
              // "Anita - Claude Code": the project and the harness, in the title (chat UX F).
              identity: subtitle ? chatIdentity(subtitle, backend) : undefined,
              onOpen: onOpenTabs, menu: openChatsMenu, news: titleNews,
            }
          : undefined}
        windowControls={windowControls}
        newChat
        onToggleFiles={onToggleFiles}
        filesOpen={filesOpen}
        filesInline={filesInline}
        isConnected={isConnected}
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
        backend={backend}
        onBackendChange={setBackend}
        compactBackend
        fastOverride={fastOverride}
        fastGlobal={fastGlobal}
        onCycleFast={() => setFastOverride(fastOverride === null ? true : fastOverride ? false : null)}
        chatModel={model}
        models={models}
        onChangeModel={setModel}
        onOpenMobileModelPicker={() => setShowModelSheet(true)}
        historyOpen={historyOpen}
        onToggleHistory={onToggleHistory}
        onNewSession={() => { onNewSession?.(); reset(); }}
        onToggleFullscreen={onToggleFullscreen}
        onToggleMode={onToggleMode}
        onClose={onClose}
        widthPresets={widthPresets}
        pickersInComposer
      />

      <div className="flex flex-1 min-h-0">
        {/* min-w-0: a flex item's min width defaults to its widest unbreakable
            line, so one long URL pushed the messages under the right rail. */}
        <div className="flex-1 min-h-0 min-w-0 flex flex-col">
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
            emptySuggestions={<EmptyChatSuggestions onPick={handleQuickPrompt} />}
            onPlayMessage={tts.enabled ? tts.playMessage : undefined}
            onStopMessage={tts.enabled ? tts.stopMessage : undefined}
            playingMessageId={tts.enabled ? tts.playingMessageId : null}
            onAbort={abort}
            onRewindToMessage={isStreaming ? undefined : rewindToMessage}
            onForkFromMessage={isStreaming ? undefined : forkFromMessage}
            queuedIds={queuedIds}
            onRemoveQueued={cancelQueued}
            onEditQueued={editQueued}
          />
        </div>
      </div>

      <ChatComposer
        remotePreview={remotePreview}
        headsetTarget={!passive}
        voice={!passive}
        inputAreaRef={inputAreaRef}
        dropdownRef={dropdownRef}
        dropdownItems={[]}
        dropdownVisible={false}
        // Unreachable while the dropdown is inert (no items, never visible);
        // present because the composer contract requires it.
        onDropdownSelect={() => {}}
        onDropdownDismiss={() => {}}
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
        onFileInputChange={handleFileInputChange}
        onRemoveAttachment={removeAttachment}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        onVoiceTextUpdate={handleVoiceTextUpdate}
        onVoiceAutoSend={handleVoiceAutoSend}
        serverStt={passive ? undefined : voiceSocket}
        onOpenVoiceSettings={() => setShowVoiceSettings(true)}
        hint="basic"
        tools={
          <ComposerPickers
            caps={CHAT_WINDOW_AGENT_CAPS}
            isMobile={isMobile}
            backend={backend}
            onBackendChange={setBackend}
            fastOverride={fastOverride}
            fastGlobal={fastGlobal}
            onCycleFast={() => setFastOverride(fastOverride === null ? true : fastOverride ? false : null)}
            chatModel={model}
            defaultModelSpec={defaultModelSpec}
            models={models}
            onChangeModel={setModel}
          />
        }
      />

      {/* The kebab's Model row. On a phone it is the only way to the model:
          the composer keeps to two rows there (CHAT-20). */}
      {showModelSheet && (
        <ModelSheet
          claudeCode={backend === 'claude-code'}
          value={model}
          onChange={setModel}
          models={models}
          defaultSpec={defaultModelSpec}
          onClose={() => setShowModelSheet(false)}
        />
      )}

      {/* The one Voice settings panel, owned by the surface (the rule every
          chat surface follows). */}
      <VoiceSettingsPanel
        isOpen={showVoiceSettings}
        onClose={() => setShowVoiceSettings(false)}
        onTestVoice={tts.testVoice}
        onOutputChange={tts.onVoiceOutputChange}
      />
    </div>
  );
}
