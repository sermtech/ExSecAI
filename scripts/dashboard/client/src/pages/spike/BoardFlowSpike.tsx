import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Undo2, X } from 'lucide-react';

import BoardCanvas from '../../components/spike/board-flow/BoardCanvas';
import BoardToolbar, { INK_COLORS } from '../../components/spike/board-flow/BoardToolbar';
import CardEditModal from '../../components/spike/board-flow/CardEditModal';
import { BoardActionsProvider, type BoardActions } from '../../components/spike/board-flow/boardActions';
import { autoArrange } from '../../components/spike/board-flow/autoArrange';
import { getCardMeta } from '../../components/spike/board-flow/cardRegistry';
import { BoardStorageError, forgetBoard, loadBoard, saveBoard } from '../../components/spike/board-flow/boardStore';
import { demoBoard } from '../../components/spike/board-flow/demoBoard';
import { placeCard } from '../../components/spike/board-flow/placement';
import type { CardDraft } from '../../components/spike/board-flow/detectCard';
import type { Board, BoardCardType } from '../../components/spike/board-flow/types';
import { usePageTitle } from '../../hooks/usePageTitle';

/**
 * SPIKE A -- the vision/ideation board, as a route you can click through.
 *
 * WHAT THIS IS FOR: judging the FEEL. Paste an image, paste a YouTube link, drag
 * a card, name a connection, scribble over the lot and pan. Everything lives in
 * localStorage; there is no server route and nothing is written to the data
 * root.
 *
 * WHAT IT REUSES: the card registry, the canvas, the freehand overlay, the dagre
 * arrange and the video-embed parser all come from the learn/space board deleted
 * in commit 880730a1, retargeted from pedagogy to ideation. The one thing NOT
 * carried over is that board's annotation bug -- see `annotationMath.ts`.
 */

const EMPTY_BOARD: Board = { schemaVersion: 1, cards: [], edges: [], annotations: [] };

const newId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

interface LoadResult { board: Board; error: string | null }

function loadOrReport(): LoadResult {
  try {
    return { board: loadBoard(), error: null };
  } catch (err) {
    if (err instanceof BoardStorageError) {
      return { board: EMPTY_BOARD, error: `${err.message} Nothing has been overwritten -- use Reset to start from the demo board.` };
    }
    throw err;
  }
}

export default function BoardFlowSpike() {
  usePageTitle('Vision board (React Flow spike)');
  const [loaded] = useState<LoadResult>(loadOrReport);
  const [board, setBoard] = useState<Board>(loaded.board);
  const [error, setError] = useState<string | null>(loaded.error);
  const [undo, setUndo] = useState<{ board: Board; label: string } | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [inkColor, setInkColor] = useState<string>(INK_COLORS[0].token);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const anchorRef = useRef<(() => { x: number; y: number }) | null>(null);

  /**
   * The live board, readable from an event handler.
   *
   * EVERY mutation goes through `commit`, and `commit` does three things in the
   * EVENT rather than in an effect: compute the next board, set it, and write it
   * to localStorage. Two reasons it is not an effect:
   *
   *   - `react-hooks/set-state-in-effect` forbids reporting a save failure from
   *     one, and a quota error that cannot be reported is a board that silently
   *     stops saving.
   *   - an updater passed to `setBoard` must be PURE, and StrictMode invokes it
   *     twice on purpose; snapshotting undo or writing storage from inside one
   *     does it twice and can do it against a board that was never rendered.
   */
  const boardRef = useRef(board);

  const commit = useCallback((update: (prev: Board) => Board) => {
    const next = update(boardRef.current);
    boardRef.current = next;
    setBoard(next);
    try {
      saveBoard(next);
    } catch (err) {
      setError(err instanceof BoardStorageError ? err.message : String(err));
    }
  }, []);

  const snapshot = useCallback((label: string) => {
    setUndo({ board: boardRef.current, label });
  }, []);

  // --- card mutations -------------------------------------------------------

  const addDraft = useCallback((draft: CardDraft, anchor: { x: number; y: number }): string => {
    const meta = getCardMeta(draft.type);
    if (!meta) throw new Error(`BoardFlowSpike: "${draft.type}" is not a registered card type`);
    const id = newId('card');
    commit((prev) => {
      const rects = prev.cards.map((c) => ({ x: c.position.x, y: c.position.y, w: c.size.w, h: c.size.h }));
      const position = placeCard(rects, anchor, meta.defaultSize);
      return {
        ...prev,
        cards: [...prev.cards, { id, type: draft.type, position, size: meta.defaultSize, data: draft.data }],
      };
    });
    return id;
  }, [commit]);

  const addType = useCallback((type: BoardCardType, anchor: { x: number; y: number }) => {
    const meta = getCardMeta(type);
    if (!meta) throw new Error(`BoardFlowSpike: "${type}" is not a registered card type`);
    // A card summoned by hand opens its editor straight away -- an empty card
    // that has to be discovered and then edited is two gestures for one intent.
    setEditingId(addDraft({ type, data: meta.blank() }, anchor));
  }, [addDraft]);

  const actions = useMemo<BoardActions>(() => ({
    patchCardData: (cardId, patch) => commit((prev) => ({
      ...prev,
      cards: prev.cards.map((c) => (c.id === cardId ? { ...c, data: { ...c.data, ...patch } } : c)),
    })),
    deleteCard: (cardId) => {
      snapshot('Card deleted');
      commit((prev) => ({
        ...prev,
        cards: prev.cards.filter((c) => c.id !== cardId),
        edges: prev.edges.filter((e) => e.source !== cardId && e.target !== cardId),
      }));
    },
    editCard: (card) => setEditingId(card.id),
    resizeCard: (cardId, size, position) => commit((prev) => ({
      ...prev,
      cards: prev.cards.map((c) => (c.id === cardId ? { ...c, size, position } : c)),
    })),
    setEdgeLabel: (edgeId, label) => commit((prev) => ({
      ...prev,
      edges: prev.edges.map((e) => (e.id === edgeId ? { ...e, label } : e)),
    })),
    deleteEdge: (edgeId) => commit((prev) => ({
      ...prev,
      edges: prev.edges.filter((e) => e.id !== edgeId),
    })),
  }), [commit, snapshot]);

  const editingCard = editingId ? board.cards.find((c) => c.id === editingId) ?? null : null;

  // --- board-level commands -------------------------------------------------

  const clearBoard = useCallback(() => {
    snapshot('Board cleared');
    commit(() => EMPTY_BOARD);
  }, [commit, snapshot]);

  const resetToDemo = useCallback(() => {
    forgetBoard();
    setError(null);
    setUndo(null);
    commit(() => demoBoard());
    setFitTrigger((n) => n + 1);
  }, [commit]);

  const undoLast = useCallback(() => {
    if (!undo) return;
    commit(() => undo.board);
    setUndo(null);
  }, [commit, undo]);

  // The undo offer expires, because an Undo button that survives ten later
  // edits restores a board the owner no longer recognises.
  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 10000);
    return () => window.clearTimeout(t);
  }, [undo]);

  const demoCount = board.cards.filter((c) => c.demo).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <BoardToolbar
        cardCount={board.cards.length}
        inkCount={board.annotations.length}
        demoCount={demoCount}
        annotating={annotating}
        inkColor={inkColor}
        onToggleAnnotating={() => setAnnotating((a) => !a)}
        onInkColor={setInkColor}
        onClearInk={() => { snapshot('Ink cleared'); commit((prev) => ({ ...prev, annotations: [] })); }}
        onAddType={(type) => {
          const anchor = anchorRef.current;
          if (!anchor) { setError('The canvas has not reported a viewport yet.'); return; }
          addType(type, anchor());
        }}
        onArrange={() => {
          snapshot('Board rearranged');
          commit((prev) => ({ ...prev, cards: autoArrange(prev.cards, prev.edges) }));
          setFitTrigger((n) => n + 1);
        }}
        onFit={() => setFitTrigger((n) => n + 1)}
        onClearBoard={clearBoard}
      />

      <BoardActionsProvider value={actions}>
        {/* No `dot-grid` here: React Flow's own dotted Background draws the same
            texture INSIDE the viewport transform, so it pans and zooms with the
            board. A second fixed grid behind it would slide against the first. */}
        <div className="relative min-h-0 flex-1">
          <BoardCanvas
            board={board}
            annotating={annotating}
            inkColor={inkColor}
            fitTrigger={fitTrigger}
            anchorRef={anchorRef}
            onMoveCard={(cardId, position) => commit((prev) => ({
              ...prev,
              cards: prev.cards.map((c) => (c.id === cardId ? { ...c, position } : c)),
            }))}
            onConnectCards={(c) => {
              if (!c.source || !c.target || c.source === c.target) return;
              commit((prev) => ({
                ...prev,
                // An empty label plus `autoEdit` is what opens the label field
                // focused on the new edge -- naming the relation is the point of
                // drawing it, so it should not need a second gesture to find.
                edges: [...prev.edges, {
                  id: newId('edge'),
                  source: c.source,
                  target: c.target,
                  sourceHandle: c.sourceHandle,
                  targetHandle: c.targetHandle,
                  label: '',
                }],
              }));
            }}
            onAddDraft={(draft, anchor) => { addDraft(draft, anchor); }}
            onAddType={addType}
            onInk={(stroke) => commit((prev) => ({ ...prev, annotations: [...prev.annotations, stroke] }))}
            onDeleteCards={(ids) => {
              snapshot(`${ids.length} card${ids.length === 1 ? '' : 's'} deleted`);
              const gone = new Set(ids);
              commit((prev) => ({
                ...prev,
                cards: prev.cards.filter((c) => !gone.has(c.id)),
                edges: prev.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
              }));
            }}
            onDeleteEdges={(ids) => commit((prev) => {
              const gone = new Set(ids);
              return { ...prev, edges: prev.edges.filter((e) => !gone.has(e.id)) };
            })}
            onError={setError}
          />

          {annotating && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-full border border-[var(--accent-primary)] bg-[var(--accent-subtle)] px-3 py-1 text-micro font-semibold uppercase tracking-[0.16em] text-[var(--accent-primary)]">
              Ink on - drag to draw, panning is paused
            </div>
          )}

          <div className="pointer-events-none absolute bottom-3 left-3 z-10 max-w-[46ch] rounded-md border border-[var(--border-default)] bg-[var(--bg-secondary)] px-2.5 py-1.5 text-micro leading-relaxed text-[var(--text-muted)] backdrop-blur-sm">
            Ctrl+V an image, a link or a YouTube url - right-click for a card -
            drag from a card edge to connect - Delete removes what is selected
          </div>
        </div>
      </BoardActionsProvider>

      {(error || undo) && (
        <div className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--border-default)] px-4 py-2">
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-[var(--status-error)]/35 bg-[var(--status-error)]/10 px-3 py-2 text-body leading-relaxed text-[var(--status-error)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="flex-1">{error}</span>
              <button
                type="button"
                onClick={resetToDemo}
                className="shrink-0 rounded-md border border-[var(--status-error)]/40 px-2 py-0.5 text-micro font-semibold transition-press hover:bg-[var(--status-error)]/15"
              >
                Reset to demo
              </button>
              <button type="button" onClick={() => setError(null)} aria-label="Dismiss" className="shrink-0 transition-press hover:text-[var(--text-primary)]">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {undo && (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-secondary)] px-3 py-2 text-body text-[var(--text-secondary)]">
              <span className="flex-1">{undo.label}.</span>
              <button
                type="button"
                onClick={undoLast}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] px-2 py-0.5 text-micro font-semibold transition-press hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
              >
                <Undo2 className="h-3 w-3" /> Undo
              </button>
            </div>
          )}
        </div>
      )}

      {editingCard && (
        <CardEditModal
          card={editingCard}
          onClose={() => setEditingId(null)}
          onSave={(data) => {
            commit((prev) => ({
              ...prev,
              cards: prev.cards.map((c) => (c.id === editingCard.id ? { ...c, data, demo: false } : c)),
            }));
            setEditingId(null);
          }}
        />
      )}
    </div>
  );
}
