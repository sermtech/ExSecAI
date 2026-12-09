import { useRef, useEffect, useState } from 'react';
import { Trash2, Loader2, LayoutList } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { deleteLiveAssistCard } from '../../lib/api';
import type { ActionCard } from '../../lib/types';
import { Button } from '../ui/Button';
import { OverflowMenu } from '../ui/OverflowMenu';
import { HOVER_REVEAL } from '../ui/touch';

interface ActionCardsPanelProps {
  cards: ActionCard[];
  streamingCards: Map<string, string>;
  activeCardId: string | null;
  hoveredChunkId: string | null;
  onCardClick: (cardId: string) => void;
  onCardHover: (cardId: string | null) => void;
  onSourceChipClick: (chunkId: string) => void;
  highlightedCardId: string | null;
  sessionId?: string;
  runId?: string;
  editable?: boolean;
  /** A running session (cards may still come) vs a finished one (LIBB-19). */
  isLive?: boolean;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-US', { hour12: false });
  } catch {
    return '';
  }
}

/** Find the chunk index from a chunkId for display. */
function chunkIndex(chunkId: string): string {
  // Extract the numeric part from chunk-{timestamp}
  const num = chunkId.replace('chunk-', '');
  return num.slice(-4); // Last 4 digits for brevity
}

export default function ActionCardsPanel({
  cards,
  streamingCards,
  activeCardId,
  hoveredChunkId,
  onCardClick,
  onCardHover,
  onSourceChipClick,
  highlightedCardId,
  sessionId,
  runId,
  editable,
  isLive = false,
}: ActionCardsPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const canEdit = editable && sessionId && runId;

  // Auto-scroll to newest card
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [cards, streamingCards]);

  const deleteMut = useMutation({
    mutationFn: (cardId: string) =>
      deleteLiveAssistCard(sessionId!, runId!, cardId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-session', sessionId] });
      setDeletingCardId(null);
    },
  });

  const confirmDelete = (cardId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    deleteMut.mutate(cardId);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 min-h-10 border-b border-line">
        <h2 className="text-body font-semibold text-fg">Actions</h2>
        {cards.length > 0 && (
          <span className="text-cap font-mono tabular-nums text-fg-muted">{cards.length}</span>
        )}
      </div>

      {/* Cards */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {cards.length === 0 && streamingCards.size === 0 && (
          <div className="text-center py-8">
            <LayoutList className="w-8 h-8 text-fg-muted mx-auto mb-2" />
            {isLive ? (
              <>
                <p className="text-sm text-fg-2">Action cards will appear as you speak</p>
                <p className="text-xs text-fg-muted mt-1">AI generates summaries from your conversation</p>
              </>
            ) : (
              <p className="text-sm text-fg-2">No action cards in this session</p>
            )}
          </div>
        )}

        {cards.map((card) => {
          const isActive = activeCardId === card.cardId;
          const isHighlighted =
            highlightedCardId === card.cardId ||
            (hoveredChunkId !== null && card.chunkId === hoveredChunkId);
          const isDeleting = deletingCardId === card.cardId;

          return (
            <div
              key={card.cardId}
              data-card-id={card.cardId}
              aria-current={isActive ? 'true' : undefined}
              className={`group rounded-md px-2 py-1.5 cursor-pointer transition-colors ${
                isActive
                  ? 'bg-[var(--surface-strong)]'
                  : isHighlighted
                  ? 'bg-surface-2'
                  : 'hover:bg-surface-2'
              }`}
              onClick={() => onCardClick(card.cardId)}
              onMouseEnter={() => onCardHover(card.cardId)}
              onMouseLeave={() => onCardHover(null)}
            >
              {/* Top row: timestamp + source chip + actions */}
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-mini text-fg-muted font-mono tabular-nums">
                    {formatTime(card.timestamp)}
                  </span>
                  {card.edited && (
                    <span className="text-mini text-fg-muted italic">(edited)</span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {/* Source chip first, then the card's "..." (Delete, red only
                      inside the menu). The wrapper keeps menu clicks from
                      selecting the card. */}
                  {/* Source chip: small ink, a 44px box on a finger. */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSourceChipClick(card.chunkId);
                    }}
                    title="Show source transcript"
                    className="group/chip relative before:absolute before:content-[''] before:inset-0 inline-flex items-center justify-center coarse:min-w-11 coarse:min-h-11 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <span className="text-mini font-mono tabular-nums px-1 py-0.5 rounded text-fg-muted group-hover/chip:text-fg group-hover/chip:bg-surface-2 group-active/chip:opacity-70">
                      #{chunkIndex(card.chunkId)}
                    </span>
                  </button>
                  {canEdit && !isDeleting && (
                    <span className={HOVER_REVEAL} onClick={(e) => e.stopPropagation()}>
                      <OverflowMenu
                        label={card.title}
                        size="sm"
                        actions={[{ label: 'Delete card', icon: Trash2, danger: true, onSelect: () => setDeletingCardId(card.cardId) }]}
                      />
                    </span>
                  )}
                </div>
              </div>

              {/* Delete confirmation */}
              {isDeleting && (
                <div className="flex items-center flex-wrap gap-2 py-1 text-xs" onClick={(e) => e.stopPropagation()}>
                  <span className="text-fg-2">Delete this card?</span>
                  <Button variant="danger" size="sm" loading={deleteMut.isPending} onClick={(e) => confirmDelete(card.cardId, e)}>
                    Delete
                  </Button>
                  <Button
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeletingCardId(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              )}

              {!isDeleting && (
                <>
                  {/* Title */}
                  <div className="text-sm font-semibold text-fg truncate" title={card.title}>
                    {card.title}
                  </div>
                  {/* Summary */}
                  <div
                    className="text-xs text-fg-2 mt-0.5 leading-snug"
                    style={{
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {card.summary}
                  </div>
                </>
              )}
            </div>
          );
        })}

        {/* Streaming card indicators */}
        {Array.from(streamingCards.entries()).map(([cardId]) => {
          const isStreamActive = activeCardId === cardId;
          return (
            <div
              key={cardId}
              aria-current={isStreamActive ? 'true' : undefined}
              className={`rounded-md border border-dashed px-2 py-2 cursor-pointer transition-colors ${
                isStreamActive ? 'border-line-strong bg-surface-2' : 'border-line hover:bg-surface-2'
              }`}
              onClick={() => onCardClick(cardId)}
            >
              <div className="flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 text-fg-muted animate-spin flex-shrink-0" />
                <span className="text-xs text-fg-2 truncate">
                  Analyzing transcript...
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
