import { useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { X, PanelRightClose, PanelRight, Minus, MessageSquare, GripVertical, Maximize2, Minimize2 } from 'lucide-react';
import { useWorkspaceAgent } from '../../../hooks/useWorkspaceAgent';
import { useAttachments } from '../../../hooks/useAttachments';
import { useScreenAttach } from '../../../hooks/useScreenAttach';
import { useWorkspaceScreenShare } from '../../../hooks/useWorkspaceScreenShare';
import { screenShareControl } from '../../../hooks/useComposerScreenShare';
import { useComposerDrop } from '../../../hooks/useComposerDrop';
import { appendReference, type ComposerScope } from '../../../lib/composer-drop';
import { appendRestoredDraft } from '../../../lib/turn-stop';
import { WorkspaceFolderContext } from '../workspace-folder-context';
import { useIsCompact } from '../../../hooks/useIsMobile';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import { useModels } from '../../../hooks/useModels';
import { useSlashMentions } from '../../../hooks/useSlashMentions';
import { useWorkspaceFileList } from '../../../hooks/useWorkspaceFileList';
import { resolveDropdownAction, type DropdownItem } from '../../../lib/slash-mentions';
import type { useDockState } from './useDockState';
import { dockContextChips, type StagedContext } from './agentDockContext';
import { clampDockWidth, clampFloatRect, isMobileSurface, type SurfaceSize } from './dockGeometry';
import { useChatComposer } from '../../../hooks/useChatComposer';
import { useChatScroll } from '../../../hooks/useChatScroll';
import ChatSurfaceHeader from '../../chat/shell/ChatSurfaceHeader';
import { DOCK_CHAT_CAPS } from '../../../lib/chat-surface-model';
import ChatMessageList from '../../chat/ChatMessageList';
import ChatComposer from '../../chat/ChatComposer';
import VoiceSettingsPanel from '../../VoiceSettingsPanel';
import { IconButton } from '../../ui/IconButton';
import { TOUCH_HIT } from '../../ui/touch';

const WIDTH_PRESETS = [320, 420, 560, 720];
// Docked-width clamp bounds (mirrors useDockState's DEFAULT_MIN/MAX_WIDTH).
const MIN_DOCK_WIDTH = 320;
const MAX_DOCK_WIDTH = 720;

/**
 * AgentDock -- the dockable/floating/collapsible/expandable chat panel reused
 * across workspace surfaces (currently WorkspaceLessonPanel; formerly the Space
 * surface). Reuses the shared workspace agent socket (via useWorkspaceAgent, NOT
 * a second useWorkspaceAgentSocket instance -- that would open a duplicate
 * socket) and the same ChatMessageList + ChatComposer leaves that AgentLane uses.
 *
 * Scoped to a chat: no file rail, no Changes panel, no TTS chrome, no
 * spawned-task cards. Those stay on the Agent tab per the design brief
 * (section 10, "Open questions"). It DOES mirror AgentLane's rich composer
 * (ChatComposer + the / @ slash-and-file mention dropdown, wired via
 * useSlashMentions + useWorkspaceFileList) and its compact model+backend
 * picker, so the dock is a full chat, not a stripped one.
 *
 * The mounting panel owns the dock geometry, staged context, composer seed, and
 * watches the shared socket's agentPhase to refetch on turn end (see
 * shouldRefetchOnPhase.ts) -- this component only renders the chat itself.
 */

export interface AgentDockProps {
  dock: ReturnType<typeof useDockState>;
  /** External composer seed (e.g. a future "Chat about this card" action).
   *  nonce makes re-seeding the SAME text re-fire (mirrors AgentLane's seed
   *  effect). Does NOT auto-send. */
  seededText?: { text: string; nonce: number } | null;
  onSeededConsumed?: () => void;
  stagedContext: StagedContext[];
  onClearContext: (id: string) => void;
  /** Size (in px) of the surface the dock lives in -- used to clamp the docked
   *  width to a fraction of the surface and to decide the mobile bottom-sheet
   *  fallback for THIS surface (independent of the app-shell's own viewport
   *  breakpoint). Measured by the parent via ResizeObserver. */
  surfaceSize: SurfaceSize;
  /** Workspace id, used ONLY to power the composer's `@file:` mentions
   *  (useWorkspaceFileList). Optional: omitting it leaves the dock fully
   *  functional -- the slash-command dropdown still works, file suggestions are
   *  just empty. The shared socket does not expose the id, so callers that
   *  already have it (e.g. WorkspaceLessonPanel) pass it. */
  workspaceId?: string;
  /** Optional transform applied to the outgoing prompt text right before send.
   *  Kept generic (the dock is not lesson-aware): the mounting panel uses it to
   *  prepend standing context (e.g. WorkspaceLessonPanel grounds the agent at the
   *  lesson's JSON file). The panel decides WHEN to prepend (e.g. once per lesson). */
  transformOutgoing?: (text: string) => string;
}

export default function AgentDock({
  dock,
  seededText,
  onSeededConsumed,
  stagedContext,
  onClearContext,
  surfaceSize,
  workspaceId,
  transformOutgoing,
}: AgentDockProps) {
  const isCompactShell = useIsCompact();
  // The dock's own mobile fallback is surface-width driven (design brief
  // section 6/7: "< ~720px surface"), OR'd with the app-shell's viewport
  // breakpoint so a narrow phone viewport also gets the bottom sheet even
  // before the surface has been measured.
  const isMobile = isCompactShell || isMobileSurface(surfaceSize.width);

  // Only the expanded (maximized, desktop) mode draws a scrim over the page, so
  // it is the only mode that is modal and the only one that is trapped. The
  // docked, floating and sheet modes all leave the surface behind them usable.
  const maximizedRef = useRef<HTMLDivElement>(null);
  useFocusTrap(maximizedRef, !isMobile && dock.maximized);

  const {
    messages,
    isConnected,
    isStreaming,
    currentStreamText,
    liveActivity,
    agentPhase,
    phaseStartedAt,
    sendPrompt,
    abort,
    isStopping,
    onRestoreDraftRef,
    queuedIds,
    cancelQueued,
    editQueued,
    reset,
    backend,
    model,
    setBackend,
    setModel,
    voiceSocket,
  } = useWorkspaceAgent();
  const { models } = useModels();

  const [input, setInput] = useState('');
  // Caret position + a dismissed flag drive the / @ command dropdown (reused
  // from the chat composer, mirroring AgentLane). Dismiss is non-destructive.
  const [cursor, setCursor] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);

  // Stick-to-bottom, shared with ChatPanel and AgentLane.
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

  // A dropped OS file is saved into the workspace, in the folder the file rail
  // has selected. The dock is mounted inside WorkspaceFolderContext today; it
  // reads the context OPTIONALLY because `workspaceId` is optional here, and a
  // dock with no workspace has nowhere to put a file -- which the null scope
  // turns into a visible refusal rather than a silent inline-only drop.
  const folder = useContext(WorkspaceFolderContext);
  const composerScope = useMemo<ComposerScope | null>(
    () => (workspaceId ? { kind: 'workspace', workspaceId } : null),
    [workspaceId],
  );
  const drop = useComposerDrop({
    scope: composerScope,
    selectedDir: folder?.selectedDir,
    onInsertReference: (reference) => setInput((prev) => appendReference(prev, reference)),
    onInlineImages: addFiles,
  });

  // Composer refs + handlers, shared with ChatPanel and AgentLane. Placed after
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

  const chips = dockContextChips(stagedContext);

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text && !hasAttachments) return;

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

    const outgoing = transformOutgoing ? transformOutgoing(finalText) : finalText;
    // Refused = the socket is not open (a chat switch, a phone waking): keep
    // the draft and attachments rather than lose words shown as sent.
    if (!sendPrompt(outgoing, images.length > 0 ? images : undefined)) return;

    setInput('');
    clearAttachments();
    markSent();
  }, [takeShareFrames, input, hasAttachments, getProcessedData, sendPrompt, clearAttachments, transformOutgoing, markSent]);

  const handleDropdownSelect = useCallback((item: DropdownItem) => {
    const result = resolveDropdownAction(item.action, input, cursor, parseResult.triggerStart);
    if (result) {
      setInput(result.newInput);
      setCursor(result.newCursor);
    } else {
      // resolveDropdownAction returns null only for send_ws actions. /clear ->
      // reset the agent session; either way clear the trigger text so the
      // dropdown doesn't loop open.
      if (item.action.type === 'send_ws' && item.action.msgType === 'new_session') reset();
      setInput('');
      setCursor(0);
    }
    setSlashDismissed(false);
    focusComposer();
  }, [input, cursor, parseResult.triggerStart, reset, focusComposer]);

  const handleVoiceAutoSend = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // Refused: the dictated words go into the composer, never into the void.
      if (!sendPrompt(trimmed)) {
        setInput((prev) => (prev ? `${prev} ${trimmed}` : trimmed));
        return;
      }
      markSent();
    },
    [sendPrompt, markSent]
  );

  // External composer seed: drop the provided text into the composer and
  // focus. nonce makes repeat-seeding the same text re-fire. Does NOT
  // auto-send -- the user adds their instruction (mirrors AgentLane's seed
  // effect, including the eslint scope for the setState-in-effect pattern).
  const lastSeedNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!seededText || seededText.nonce === lastSeedNonce.current) return;
    lastSeedNonce.current = seededText.nonce;
    setInput(seededText.text);
    focusComposer();
    onSeededConsumed?.();
  }, [seededText, onSeededConsumed, focusComposer]);

  // A stop returns the words of prompts the agent never read, appended so
  // anything typed survives. Shared slot with AgentLane: see its twin effect.
  useEffect(() => {
    const restore = (text: string) => {
      setInput((prev) => appendRestoredDraft(prev, text));
      focusComposer();
    };
    onRestoreDraftRef.current = restore;
    return () => { if (onRestoreDraftRef.current === restore) onRestoreDraftRef.current = null; };
  }, [onRestoreDraftRef, focusComposer]);


  // Unread dot on the collapsed rail: a turn finished (message count grew)
  // while the dock was collapsed. Cleared the moment the user expands.
  const messageCountRef = useRef(messages.length);
  const [hasUnread, setHasUnread] = useState(false);
  // The composer's mic gear opens the one Voice settings panel. The dock has
  // no kokoro voice catalog of its own, so the Voice select shows the saved
  // voice and says where to change it.
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  useEffect(() => {
    const grew = messages.length > messageCountRef.current;
    messageCountRef.current = messages.length;
    if (grew && dock.collapsed) setHasUnread(true);
  }, [messages.length, dock.collapsed]);
  useEffect(() => {
    if (!dock.collapsed) setHasUnread(false);
  }, [dock.collapsed]);

  // Esc collapses the dock (design brief section 7 "Keyboard"). Scoped to
  // when the dock is open and not already collapsed, so Esc elsewhere (e.g.
  // closing a modal) is untouched.
  useEffect(() => {
    if (dock.collapsed) return undefined;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') dock.setCollapsed(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dock.collapsed]);

  // --- Docked resize: left-edge drag handle, clamped to [min, min(max, 40%
  // of the surface)]. Only width animates during drag (no layout thrash). ---
  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onResizeHandlePointerDown = useCallback(
    (e: ReactPointerEvent) => {
      e.preventDefault();
      resizeStateRef.current = { startX: e.clientX, startWidth: dock.width };
      const onMove = (ev: PointerEvent) => {
        if (!resizeStateRef.current) return;
        // Dragging the LEFT edge left (negative delta) widens a right-docked
        // panel, so width = start - delta.
        const delta = ev.clientX - resizeStateRef.current.startX;
        const next = clampDockWidth(resizeStateRef.current.startWidth - delta, surfaceSize.width, MIN_DOCK_WIDTH, MAX_DOCK_WIDTH);
        dock.setWidth(next);
      };
      const onUp = () => {
        resizeStateRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [dock, surfaceSize.width],
  );

  const onResizeHandleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const step = 24;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        dock.setWidth(clampDockWidth(dock.width + step, surfaceSize.width, MIN_DOCK_WIDTH, MAX_DOCK_WIDTH));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        dock.setWidth(clampDockWidth(dock.width - step, surfaceSize.width, MIN_DOCK_WIDTH, MAX_DOCK_WIDTH));
      }
    },
    [dock, surfaceSize.width],
  );

  // --- Floating window: title-bar drag (position) + corner-handle resize
  // (size). `position: fixed` is viewport-relative (matching
  // SpacePromptComposer's popover, which anchors at raw e.clientX/clientY),
  // so the clamp uses window.innerWidth/innerHeight, NOT surfaceSize (which
  // is the narrower surface-body rect and would clamp the window as if the
  // sidebar/header didn't exist). ---
  const floatDragRef = useRef<{ startX: number; startY: number; startLeft: number; startTop: number } | null>(null);
  const onFloatTitlePointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if ((e.target as HTMLElement).closest('button')) return;
      floatDragRef.current = { startX: e.clientX, startY: e.clientY, startLeft: dock.float.x, startTop: dock.float.y };
      const onMove = (ev: PointerEvent) => {
        if (!floatDragRef.current) return;
        const dx = ev.clientX - floatDragRef.current.startX;
        const dy = ev.clientY - floatDragRef.current.startY;
        const next = clampFloatRect(
          { x: floatDragRef.current.startLeft + dx, y: floatDragRef.current.startTop + dy, w: dock.float.w, h: dock.float.h },
          { width: window.innerWidth, height: window.innerHeight },
        );
        dock.setFloat({ x: next.x, y: next.y });
      };
      const onUp = () => {
        floatDragRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [dock],
  );

  const floatResizeRef = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null);
  const onFloatResizePointerDown = useCallback(
    (e: ReactPointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      floatResizeRef.current = { startX: e.clientX, startY: e.clientY, startW: dock.float.w, startH: dock.float.h };
      const onMove = (ev: PointerEvent) => {
        if (!floatResizeRef.current) return;
        const dw = ev.clientX - floatResizeRef.current.startX;
        const dh = ev.clientY - floatResizeRef.current.startY;
        const next = clampFloatRect(
          { x: dock.float.x, y: dock.float.y, w: floatResizeRef.current.startW + dw, h: floatResizeRef.current.startH + dh },
          { width: window.innerWidth, height: window.innerHeight },
        );
        dock.setFloat({ w: next.w, h: next.h });
      };
      const onUp = () => {
        floatResizeRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [dock],
  );

  if (dock.collapsed) {
    return (
      <div
        role="region"
        aria-label="Workspace chat (collapsed)"
        className="agent-dock-rail-fade-in shrink-0 w-9 coarse:w-12 flex flex-col items-center gap-2.5 pt-1 border-l border-line bg-surface"
      >
        <span className="relative inline-flex">
          <IconButton icon={MessageSquare} label="Show chat panel" size="sm" onClick={() => dock.setCollapsed(false)} />
          {(isStreaming || hasUnread) && (
            <span aria-hidden="true" className="pointer-events-none absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-accent animate-pulse" />
          )}
        </span>
      </div>
    );
  }

  // Effective mode for THIS render: mobile always wins regardless of the
  // persisted dock.mode (undock/float is disabled on mobile per the design
  // brief), so a workspace that was left floating on desktop still gets the
  // bottom sheet on a phone.
  const effectiveMode: 'docked' | 'floating' | 'sheet' = isMobile ? 'sheet' : dock.mode;

  // The dock's geometry controls: width presets, expand, undock, collapse.
  // Dock-specific by nature -- no other surface has four layout modes -- so they
  // ride the shell header's `headerExtras` slot rather than becoming caps.
  const dockControls = (
    <>
      {effectiveMode === 'floating' && (
        <GripVertical className="w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
      )}
      {effectiveMode === 'docked' && !dock.maximized && (
        <div className="hidden sm:flex items-center gap-1" role="group" aria-label="Dock width presets">
          {WIDTH_PRESETS.map((w) => {
            const target = clampDockWidth(w, surfaceSize.width, MIN_DOCK_WIDTH, MAX_DOCK_WIDTH);
            return (
              <button
                key={w}
                type="button"
                onClick={() => dock.setWidth(target)}
                title={`Set width ${w}px`}
                aria-label={`Set chat width to ${w} pixels`}
                className={`w-2 h-2 rounded-full transition-colors active:opacity-70 ${
                  Math.round(dock.width) === target
                    ? 'bg-fg'
                    : 'bg-line-strong hover:bg-fg-muted'
                }`}
              />
            );
          })}
        </div>
      )}
      {!isMobile && (
        <IconButton
          icon={dock.maximized ? Minimize2 : Maximize2}
          label={dock.maximized ? 'Restore chat size' : 'Expand chat'}
          size="sm"
          onClick={() => dock.toggleMaximized()}
        />
      )}
      {!isMobile && !dock.maximized && (
        <IconButton
          icon={dock.mode === 'docked' ? PanelRight : PanelRightClose}
          label={dock.mode === 'docked' ? 'Undock chat' : 'Dock chat'}
          size="sm"
          onClick={() => dock.setMode(dock.mode === 'docked' ? 'floating' : 'docked')}
        />
      )}
      <IconButton icon={Minus} label="Collapse chat panel" size="sm" onClick={() => dock.setCollapsed(true)} />
    </>
  );

  const header = (
    <ChatSurfaceHeader
      caps={DOCK_CHAT_CAPS}
      isMobile={isMobile}
      showCollapsed={false}
      isConnected={isConnected}
      backend={backend}
      onBackendChange={setBackend}
      compactBackend
      chatModel={model}
      models={models}
      onChangeModel={setModel}
      ttsEnabled={false}
      ttsIsPlaying={false}
      ttsSpeaking={false}
      hasAssistantMessage={false}
      onOpenVoiceSettings={() => setShowVoiceSettings(true)}
      onToggleVoiceEnabled={() => {}}
      autoPlayEnabled={false}
      deviceNamed={false}
      onToggleAutoPlay={() => {}}
      onStopMessage={() => {}}
      onPlayLastMessage={() => {}}
      chimeEnabled={false}
      onToggleChime={() => {}}
      onNewSession={reset}
      headerExtras={dockControls}
    />
  );

  const body = (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {messages.length === 0 && !isStreaming ? (
        <div className="flex flex-col items-center justify-center gap-2 flex-1 px-4 text-center">
          <p className="text-fg text-note font-medium">Talk to your agent</p>
          <p className="text-fg-2 text-body">
            Ask the agent to make a change. Select something first to give it context.
          </p>
        </div>
      ) : (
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
          onAbort={abort}
          queuedIds={queuedIds}
          onRemoveQueued={cancelQueued}
          onEditQueued={editQueued}
        />
      )}
    </div>
  );

  const chipsRow = chips.length > 0 && (
    <div className="flex flex-wrap gap-1.5 px-2.5 pt-2 shrink-0">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full text-mini border border-line bg-surface-2 text-fg"
        >
          {chip.label}
          <button
            type="button"
            onClick={() => onClearContext(chip.id)}
            title={`Remove ${chip.label}`}
            aria-label={`Remove context ${chip.label}`}
            className={`inline-flex items-center justify-center p-0.5 rounded-full hover:bg-surface transition-colors active:opacity-70 ${TOUCH_HIT}`}
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
    </div>
  );

  // The Voice settings panel ships WITH the composer (one fragment) because the
  // dock renders `composer` from four mutually exclusive layout branches; hanging
  // it off the composer means no branch can forget it.
  const composer = (
    <>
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
      /**
       * The workspace's ONE voice socket, shared with AgentLane and the
       * workspace terminal. Passed WHOLE and never reassembled: it carries
       * `captureClaim`, which arbitrates this connection's single server-side
       * STT stream between the microphones riding it. A hand-built bundle is a
       * bundle that can omit the claim, and then two mics stream into one turn.
       *
       * This replaces a deliberate absence, not an oversight. The dock used to
       * pass nothing because a STUB of no-ops was worse than none -- it
       * satisfied the capture hook's own "is there a socket" guard, so the mic
       * opened a real AudioContext, animated as if recording, streamed speech
       * into () => {} and delivered nothing. The real socket is the fix; the
       * stub was the bug.
       */
      serverStt={voiceSocket}
      onOpenVoiceSettings={() => setShowVoiceSettings(true)}
    />
    <VoiceSettingsPanel
      isOpen={showVoiceSettings}
      onClose={() => setShowVoiceSettings(false)}
    />
    </>
  );

  // Expanded (desktop only): a large centered overlay for a roomy chat, reusing
  // the same header/body/chips/composer. A dimmed backdrop click restores. Mobile
  // already uses the full-width bottom sheet, so maximize is a no-op there.
  if (!isMobile && dock.maximized) {
    return (
      <div
        className="agent-dock-float-in fixed inset-0 z-overlay flex items-center justify-center p-4 sm:p-8"
      >
        <button
          type="button"
          aria-label="Restore chat size"
          className="absolute inset-0 bg-scrim"
          onClick={() => dock.setMaximized(false)}
        />
        {/*
          Expanded is the one dock mode with a scrim over the whole page, so it
          is the one mode that is genuinely modal -- hence dialog rather than
          the region role the docked and floating modes keep, and hence the
          trap. Both live on the PANEL: the outer layer also holds the
          full-screen restore button, and naming that the dialog would make a
          transparent rectangle its first tab stop.

          Escape is deliberately not bound. This surface is a live chat with a
          composer that may hold a half-written prompt, and the dock's own
          restore control sits in the header a few pixels away.
        */}
        <div
          ref={maximizedRef}
          role="dialog"
          aria-modal="true"
          aria-label="Workspace chat (expanded)"
          className="relative flex flex-col w-[min(1000px,94vw)] h-[min(880px,88vh)] rounded-xl border border-line bg-surface shadow-lg overflow-hidden"
        >
          {header}
          {body}
          {chipsRow}
          {composer}
        </div>
      </div>
    );
  }

  // Mobile: bottom sheet. Slides up from the bottom edge of the surface, the
  // content stays full-width above (the mounting panel renders this as an
  // absolute overlay, not a flex sibling, so the content keeps its width).
  // Undock is hidden above; there is no floating mode on mobile.
  if (effectiveMode === 'sheet') {
    return (
      <div
        role="region"
        aria-label="Workspace chat"
        className="agent-dock-sheet-in absolute inset-x-0 bottom-0 z-overlay flex flex-col rounded-t-xl border-t border-line bg-surface shadow-lg"
        style={{ height: '70vh' }}
      >
        <div className="flex-none flex justify-center pt-1.5 pb-1">
          <span className="w-9 h-1 rounded-full bg-line-strong" />
        </div>
        {header}
        {body}
        {chipsRow}
        {composer}
      </div>
    );
  }

  // Floating: position: fixed draggable/resizable window over the canvas,
  // matching SpacePromptComposer's floating-panel language (blurred surface,
  // strong shadow, the same z-[60] tier -- not a new z-index band).
  if (effectiveMode === 'floating') {
    return (
      <div
        role="region"
        aria-label="Workspace chat"
        className="agent-dock-float-in fixed z-overlay flex flex-col rounded-xl border border-line bg-surface shadow-lg overflow-hidden"
        style={{ left: dock.float.x, top: dock.float.y, width: dock.float.w, height: dock.float.h }}
      >
        <div onPointerDown={onFloatTitlePointerDown} className="cursor-grab active:cursor-grabbing">
          {header}
        </div>
        {body}
        {chipsRow}
        {composer}
        <div
          onPointerDown={onFloatResizePointerDown}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize chat window"
          title="Drag to resize"
          className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-fg-muted hover:text-fg-2"
        >
          <Maximize2 className="w-2.5 h-2.5 rotate-90" />
        </div>
      </div>
    );
  }

  // Docked: right column, left-edge resize handle. The handle is a group so
  // its hover/focus affordance covers a comfortable hit target without
  // widening the visible divider.
  return (
    <div
      role="region"
      aria-label="Workspace chat"
      className="agent-dock-slide-in relative flex shrink-0 h-full min-h-0"
      style={{ width: dock.width }}
    >
      <div
        onPointerDown={onResizeHandlePointerDown}
        onKeyDown={onResizeHandleKeyDown}
        role="slider"
        tabIndex={0}
        aria-label="Resize chat panel"
        aria-orientation="horizontal"
        aria-valuemin={MIN_DOCK_WIDTH}
        aria-valuemax={MAX_DOCK_WIDTH}
        aria-valuenow={Math.round(dock.width)}
        title="Drag to resize (or use the arrow keys)"
        className="group absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 z-10 cursor-ew-resize flex items-center justify-center focus:outline-none"
      >
        <span className="w-0.5 h-8 rounded-full bg-transparent group-hover:bg-line-strong group-focus:bg-fg-muted transition-colors" />
      </div>
      <div className="flex flex-col h-full min-h-0 w-full bg-surface border-l border-line">
        {header}
        {body}
        {chipsRow}
        {composer}
      </div>
    </div>
  );
}

// Canvas/lesson refresh is phase-based, not turn-end-ref-based: the mounting
// panel watches the shared socket's `agentPhase` directly (see
// shouldRefetchOnPhase) and refetches on a real active->idle transition. That
// keeps `onTurnEndRef` free for AgentLane's sole use (TTS auto-play) -- it is
// a single mutable-ref callback slot, so two consumers writing to it would
// silently steal each other's subscription. This dock intentionally does not
// touch onTurnEndRef.
