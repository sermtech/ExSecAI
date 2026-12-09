import { useCallback, useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { useChatSocket } from '../../hooks/useChatSocket';
import { useChatScroll } from '../../hooks/useChatScroll';
import { useAttachments } from '../../hooks/useAttachments';
import { useComposerDrop } from '../../hooks/useComposerDrop';
import { useChatComposer } from '../../hooks/useChatComposer';
import { showChatNotice } from '../../lib/chat-notice';
import { appendReference, PROJECT_COMPOSER_SCOPE } from '../../lib/composer-drop';
import { appendRestoredDraft } from '../../lib/turn-stop';
import { IconButton } from '../ui/IconButton';
import ChatMessageList from './ChatMessageList';
import ChatComposer from './ChatComposer';

interface GeneralPinnedPaneProps {
  /** The General chat this pane shows, for its whole life (keyed by it). */
  chatId: string;
  /** The navigator's name for the chat, while the socket's own title is unknown. */
  title?: string;
  /** A person can see this pane (panel open, page visible): counts for unread. */
  watching: boolean;
  /** The server moved this socket to another chat (its chat was continued in a
   *  new one, or forked): the pane follows, as the main surface would. A DELETED
   *  chat moves no socket; the navigator's prune drops it on the next load. */
  onMoved: (toChatId: string) => void;
  /** Hand the mic to this chat: the main General surface (the one with voice)
   *  moves onto it (chat-tabs#pickGeneral). The ONLY thing that moves it. */
  onUseVoice: () => void;
}

/**
 * A SECOND General chat in a split pane (components/chat/AGENTS.md "SPLIT VIEW";
 * rules in chat-tabs.ts, `split.otherKey = general:<chatId>`). It shows the chat
 * live on its own pinned socket and TYPES into it (owner 2026-11-01): a real
 * composer with no mic, no read-aloud and no dictation, so a press here moves
 * nothing and text can be selected. The mic stays with the main General surface;
 * "Use mic here" moves that surface onto this chat, the one remaining swap.
 */
export default function GeneralPinnedPane({ chatId, title, watching, onMoved, onUseVoice }: GeneralPinnedPaneProps) {
  const {
    messages, isStreaming, currentStreamText, liveActivity, agentPhase, phaseStartedAt,
    chatId: shownChatId, chatTitle, setWatching,
    isConnected, isStopping, sendPrompt, abort, queuedIds, cancelQueued, editQueued, onRestoreDraftRef,
  } = useChatSocket({ pinnedChatId: chatId });

  useEffect(() => { setWatching(watching); }, [watching, setWatching]);
  useEffect(() => {
    if (shownChatId !== null && shownChatId !== chatId) onMoved(shownChatId);
  }, [shownChatId, chatId, onMoved]);

  const { messagesEndRef, messagesContainerRef, onScroll, markSent } = useChatScroll({
    messages,
    streamText: currentStreamText,
  });

  const [input, setInput] = useState('');
  const [, setCursor] = useState(0);
  const { attachments, addFiles, removeAttachment, clearAll, getProcessedData, hasAttachments } = useAttachments();
  // Same drop rule as the main General composer: a dropped file is saved to UPLOADS/.
  const drop = useComposerDrop({
    scope: PROJECT_COMPOSER_SCOPE,
    onInsertReference: (reference) => setInput((prev) => appendReference(prev, reference)),
    onInlineImages: addFiles,
  });

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text && !hasAttachments) return;
    const { images, textParts } = getProcessedData();
    let finalText = text;
    if (textParts.length > 0) {
      const docSection = textParts.join('\n\n');
      finalText = finalText ? `${finalText}\n\n${docSection}` : docSection;
    }
    if (!finalText && images.length > 0) finalText = 'Please analyze the attached image(s).';
    // Refused = the socket is not open: keep the words, and say so, as the main composer does.
    if (!sendPrompt(finalText, images.length > 0 ? images : undefined)) {
      showChatNotice('error', 'Not connected yet -- message not sent. Try again in a moment.');
      return;
    }
    setInput('');
    clearAll();
    markSent();
  }, [input, hasAttachments, getProcessedData, sendPrompt, clearAll, markSent]);

  const {
    textareaRef, fileInputRef, inputAreaRef, dropdownRef,
    onInputChange, onKeyDown, onFilePick, onFileInputChange, onVoiceTextUpdate,
  } = useChatComposer({
    input, setInput, setCursor,
    onSend: handleSend,
    onAbort: abort,
    isStreaming,
    acceptFiles: drop.acceptFiles,
  });

  // A queued prompt taken back to edit, or one Stop returned unread, comes back HERE,
  // after anything already typed (as on every other composer).
  useEffect(() => {
    onRestoreDraftRef.current = (text: string) => {
      setInput((prev) => appendRestoredDraft(prev, text));
      textareaRef.current?.focus();
    };
    return () => { onRestoreDraftRef.current = null; };
  }, [onRestoreDraftRef, textareaRef]);

  const name = chatTitle ?? title ?? 'General chat';
  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0" data-testid="general-pinned-pane">
      <div className="h-11 max-lg:box-content lg:h-10 flex items-center gap-1 px-3 border-b border-line shrink-0">
        <span className="flex flex-col items-start min-w-0 flex-1 overflow-hidden leading-tight text-body font-medium">
          <span data-chat-title="" className="truncate max-w-full">{name}</span>
          <span className="truncate max-w-full text-cap font-normal text-fg-muted">General</span>
        </span>
        <IconButton icon={Mic} label="Use mic here" size="sm" onClick={onUseVoice} />
      </div>
      <div className="flex flex-1 min-h-0">
        <div className="flex-1 min-h-0 min-w-0 flex flex-col">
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
        </div>
      </div>
      <ChatComposer
        headsetTarget={false}
        voice={false}
        inputAreaRef={inputAreaRef}
        dropdownRef={dropdownRef}
        dropdownItems={[]}
        dropdownVisible={false}
        // Inert: this composer has no slash dropdown (no items, never visible).
        onDropdownSelect={() => {}}
        onDropdownDismiss={() => {}}
        input={input}
        isConnected={isConnected}
        isStreaming={isStreaming}
        isStopping={isStopping}
        isMobile={false}
        hasAttachments={hasAttachments}
        attachments={attachments}
        isDragOver={drop.isDragOver}
        textareaRef={textareaRef}
        fileInputRef={fileInputRef}
        onInputChange={onInputChange}
        onKeyDown={onKeyDown}
        onPaste={drop.onPaste}
        onSend={handleSend}
        onAbort={abort}
        onFilePick={onFilePick}
        onFileInputChange={onFileInputChange}
        onRemoveAttachment={removeAttachment}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        onVoiceTextUpdate={onVoiceTextUpdate}
        // Unreachable with voice off; the composer contract requires them.
        onVoiceAutoSend={() => {}}
        onOpenVoiceSettings={() => {}}
        hint="basic"
      />
    </div>
  );
}
