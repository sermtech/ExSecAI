import { useRef, useEffect, useState, useCallback } from 'react';
import { Pin, PinOff, Pencil, Trash2, Check, X, Mic, Keyboard, SendHorizontal, Star, ArrowDown, Loader2 } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateLiveAssistChunk, deleteLiveAssistChunk } from '../../lib/api';
import type { TranscriptChunk } from '../../lib/types';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { HOVER_REVEAL } from '../ui/touch';
import { OverflowMenu } from '../ui/OverflowMenu';
import { Input, Textarea } from '../ui/Field';

interface TranscriptPanelProps {
  chunks: TranscriptChunk[];
  processingChunkIds: Set<string>;
  currentPeek: string;
  hoveredCardId: string | null;
  onChunkHover: (chunkId: string | null) => void;
  onMarkerClick: (cardId: string) => void;
  highlightedChunkId: string | null;
  sessionId?: string;
  runId?: string;
  editable?: boolean;
  onSendText?: (text: string) => void;
  isLive?: boolean;
  pinnedChunkIds?: Set<string>;
  onTogglePin?: (chunkId: string) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-US', { hour12: false });
  } catch {
    return '';
  }
}

export default function TranscriptPanel({
  chunks,
  processingChunkIds,
  currentPeek,
  hoveredCardId,
  onChunkHover,
  onMarkerClick,
  highlightedChunkId,
  sessionId,
  runId,
  editable,
  onSendText,
  isLive,
  pinnedChunkIds,
  onTogglePin,
}: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [editingChunkId, setEditingChunkId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [deletingChunkId, setDeletingChunkId] = useState<string | null>(null);
  const [textInput, setTextInput] = useState('');
  const queryClient = useQueryClient();

  const canEdit = editable && sessionId && runId;

  // Detect user manual scroll to pause auto-scroll
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScroll = () => {
      const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      if (isAtBottom) {
        setAutoScroll(true);
        setHasNewMessages(false);
      } else if (autoScroll) {
        // User scrolled up manually
        setAutoScroll(false);
      }
    };
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [autoScroll]);

  // Auto-scroll to bottom when new chunks arrive (smooth)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    } else if (!autoScroll && chunks.length > 0) {
      setHasNewMessages(true);
    }
  }, [chunks, currentPeek, autoScroll]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      setAutoScroll(true);
      setHasNewMessages(false);
    }
  }, []);

  const isChunkHighlighted = useCallback(
    (chunk: TranscriptChunk) => {
      if (highlightedChunkId === chunk.chunkId) return true;
      if (hoveredCardId && chunk.linkedCards.includes(hoveredCardId)) return true;
      return false;
    },
    [highlightedChunkId, hoveredCardId]
  );

  // Mutations
  const updateMut = useMutation({
    mutationFn: ({ chunkId, text }: { chunkId: string; text: string }) =>
      updateLiveAssistChunk(sessionId!, runId!, chunkId, text),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-session', sessionId] });
      setEditingChunkId(null);
    },
  });

  const deleteMut = useMutation({
    mutationFn: (chunkId: string) =>
      deleteLiveAssistChunk(sessionId!, runId!, chunkId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-session', sessionId] });
      setDeletingChunkId(null);
    },
  });

  const startEdit = (chunk: TranscriptChunk) => {
    setEditingChunkId(chunk.chunkId);
    setEditText(chunk.text);
  };

  const cancelEdit = () => {
    setEditingChunkId(null);
    setEditText('');
  };

  const saveEdit = (chunkId: string) => {
    if (!editText.trim()) return;
    updateMut.mutate({ chunkId, text: editText });
  };

  const confirmDelete = (chunkId: string) => {
    deleteMut.mutate(chunkId);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between pl-3 pr-1 min-h-10 border-b border-line">
        <h2 className="text-body font-semibold text-fg">Transcript</h2>
        <IconButton
          icon={autoScroll ? Pin : PinOff}
          label={autoScroll ? 'Disable auto-scroll' : 'Enable auto-scroll'}
          size="sm"
          onClick={() => setAutoScroll((prev) => !prev)}
        />
      </div>

      {/* Chunks */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-2 py-1">
        {chunks.length === 0 && !currentPeek && isLive && (
          <div className="text-center py-8">
            <Mic className="w-8 h-8 text-fg-muted mx-auto mb-2" />
            <p className="text-sm text-fg-2">Listening for voice input...</p>
            <p className="text-xs text-fg-muted mt-1">Speak or type a message below</p>
          </div>
        )}
        {chunks.length === 0 && !currentPeek && !isLive && (
          <div className="text-center py-8">
            <Mic className="w-8 h-8 text-fg-muted mx-auto mb-2 opacity-40" />
            <p className="text-sm text-fg-2">No transcript recorded in this session</p>
          </div>
        )}

        {chunks.map((chunk) => {
          const isProcessing = processingChunkIds.has(chunk.chunkId);
          const isHighlighted = isChunkHighlighted(chunk);
          const isEditing = editingChunkId === chunk.chunkId;
          const isDeleting = deletingChunkId === chunk.chunkId;
          const isPinned = pinnedChunkIds?.has(chunk.chunkId);

          return (
            <div
              key={chunk.chunkId}
              data-chunk-id={chunk.chunkId}
              aria-busy={isProcessing || undefined}
              className={`group px-2 py-1.5 border-b border-line last:border-b-0 transition-colors ${
                isHighlighted || isPinned ? 'bg-surface-2' : ''
              }`}
              onMouseEnter={() => onChunkHover(chunk.chunkId)}
              onMouseLeave={() => onChunkHover(null)}
            >
              <div className="flex items-center justify-between mb-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-mini text-fg-muted font-mono tabular-nums">
                    {formatTime(chunk.timestamp)}
                  </span>
                  {chunk.source === 'text' ? (
                    <Keyboard className="w-3 h-3 text-fg-muted flex-shrink-0" aria-label="Typed" />
                  ) : (
                    <Mic className="w-3 h-3 text-fg-muted flex-shrink-0" aria-label="Spoken" />
                  )}
                  {chunk.edited && (
                    <span className="text-mini text-fg-muted italic">(edited)</span>
                  )}
                  {/* The agent is reading this chunk: a static glyph and a word,
                      not a pulse (the status bar's dot is the one live signal). */}
                  {isProcessing && (
                    <span className="inline-flex items-center gap-1 text-mini text-fg-muted">
                      <Loader2 className="w-3 h-3" aria-hidden="true" />
                      processing
                    </span>
                  )}
                </div>
                {/* Row actions. With a mouse they appear on hover or keyboard
                    focus; with a finger they are always drawn (there is no
                    hover to reveal them). */}
                <div className="flex items-center gap-0.5 coarse:gap-1">
                  {/* Pin/bookmark star */}
                  {onTogglePin && (
                    <button
                      type="button"
                      onClick={() => onTogglePin(chunk.chunkId)}
                      aria-pressed={!!isPinned}
                      className={`relative before:absolute before:content-[''] before:inset-0 w-7 h-7 coarse:min-w-11 coarse:min-h-11 flex items-center justify-center rounded transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                        isPinned
                          ? 'text-warn'
                          : `text-fg-muted hover:text-fg ${HOVER_REVEAL}`
                      }`}
                      title={isPinned ? 'Unpin chunk' : 'Pin chunk'}
                      aria-label={isPinned ? 'Unpin chunk' : 'Pin chunk'}
                    >
                      <Star className={`w-3 h-3 coarse:w-4 coarse:h-4 ${isPinned ? 'fill-current' : ''}`} />
                    </button>
                  )}
                  {/* Edit and Delete live in the chunk's "..." (red only inside
                      the menu item and the confirm). */}
                  {canEdit && !isEditing && !isDeleting && (
                    <span className={HOVER_REVEAL}>
                      <OverflowMenu
                        label={`chunk ${formatTime(chunk.timestamp)}`}
                        size="sm"
                        actions={[
                          { label: 'Edit chunk', icon: Pencil, onSelect: () => startEdit(chunk) },
                          { label: 'Delete chunk', icon: Trash2, danger: true, onSelect: () => setDeletingChunkId(chunk.chunkId) },
                        ]}
                      />
                    </span>
                  )}
                </div>
              </div>

              {/* Delete confirmation */}
              {isDeleting && (
                <div className="flex items-center flex-wrap gap-2 py-1 text-xs">
                  <span className="text-fg-2">Delete this chunk?</span>
                  <Button variant="danger" size="sm" loading={deleteMut.isPending} onClick={() => confirmDelete(chunk.chunkId)}>
                    Delete
                  </Button>
                  <Button size="sm" onClick={() => setDeletingChunkId(null)}>
                    Cancel
                  </Button>
                </div>
              )}

              {/* Inline edit */}
              {isEditing ? (
                <div className="space-y-1">
                  <Textarea
                    aria-label="Chunk text"
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.ctrlKey) {
                        e.preventDefault();
                        saveEdit(chunk.chunkId);
                      }
                      if (e.key === 'Escape') cancelEdit();
                    }}
                    className="resize-none"
                    rows={3}
                    autoFocus
                  />
                  <div className="flex items-center flex-wrap gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={Check}
                      loading={updateMut.isPending}
                      disabled={!editText.trim()}
                      onClick={() => saveEdit(chunk.chunkId)}
                    >
                      {updateMut.isPending ? 'Saving...' : 'Save'}
                    </Button>
                    <Button size="sm" icon={X} onClick={cancelEdit}>
                      Cancel
                    </Button>
                    <span className="hidden fine:inline text-mini text-fg-muted ml-auto">Ctrl+Enter to save</span>
                  </div>
                </div>
              ) : (
                !isDeleting && (
                  <div className="text-sm text-fg leading-relaxed">
                    {chunk.text}
                    {/* Marker badges for linked cards: a 16px dot (20 on a
                        finger) inside a 44px box on a touch screen. */}
                    {chunk.linkedCards.map((cardId, idx) => (
                      <button
                        key={cardId}
                        type="button"
                        onClick={() => onMarkerClick(cardId)}
                        className="group/marker inline-flex items-center justify-center align-middle ml-1 coarse:ml-0 coarse:min-w-11 coarse:min-h-11 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded"
                        title={`Card #${idx + 1}`}
                        aria-label={`Show card ${idx + 1}`}
                      >
                        <span className="inline-flex items-center justify-center w-4 h-4 coarse:w-5 coarse:h-5 rounded-full border border-line-strong bg-surface-2 text-mini font-mono text-fg-2 group-hover/marker:text-fg group-active/marker:opacity-70">
                          {idx + 1}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
          );
        })}

        {/* Live peek (current in-progress speech) */}
        {currentPeek && (
          <div className="px-2 py-1.5">
            <div className="text-sm text-fg-muted italic leading-relaxed">
              {currentPeek}
            </div>
          </div>
        )}
      </div>

      {/* "New messages" floating button when auto-scroll paused */}
      {hasNewMessages && !autoScroll && (
        <div className="relative">
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 before:absolute before:content-[''] before:inset-0 flex items-center gap-1 min-h-7 coarse:min-h-11 px-3 rounded-full border border-line-strong bg-surface text-fg text-xs font-medium shadow-sm hover:bg-surface-2 active:opacity-70 transition-colors z-sticky focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <ArrowDown className="w-3 h-3" />
            New messages
          </button>
        </div>
      )}

      {/* Text input bar (only during active live sessions) */}
      {isLive && onSendText && (
        <div className="border-t border-line px-3 py-2">
          <div className="flex items-center gap-2 min-w-0">
            <Input
              type="text"
              aria-label="Type a message"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && textInput.trim()) {
                  onSendText(textInput.trim());
                  setTextInput('');
                }
              }}
              placeholder="Type to add to the transcript"
              className="flex-1 min-w-0"
            />
            <IconButton
              icon={SendHorizontal}
              label="Send message"
              disabled={!textInput.trim()}
              onClick={() => {
                if (textInput.trim()) {
                  onSendText(textInput.trim());
                  setTextInput('');
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
