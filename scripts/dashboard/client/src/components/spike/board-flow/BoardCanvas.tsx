import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, BackgroundVariant, ConnectionMode, Controls, MiniMap, ReactFlow, ReactFlowProvider,
  useNodesInitialized, useNodesState, useReactFlow,
  type Connection, type Edge, type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import AnnotationLayer from './AnnotationLayer';
import BoardCardNode from './BoardCardNode';
import LabeledEdge from './LabeledEdge';
import SummonMenu from './SummonMenu';
import { getCardMeta } from './cardRegistry';
import { detectFromText, imageDraftFromDataUrl, type CardDraft } from './detectCard';
import { ABSOLUTE_MIN_ZOOM, READABLE_FIT, WHOLE_GRAPH_FIT } from '../../../lib/canvas-zoom';
import { prefersReducedMotion } from '../../../lib/motion';
import type { Board, BoardAnnotation, BoardCard, BoardCardType } from './types';

// Module-level consts: a fresh object here re-registers the types on every
// render and React Flow warns about it. (Kept verbatim from the deleted
// LearnCanvas, which had already learned this.)
const nodeTypes = { boardCard: BoardCardNode };
const edgeTypes = { labeled: LabeledEdge };

export interface BoardCanvasProps {
  board: Board;
  annotating: boolean;
  inkColor: string;
  /** Bumped by the parent to request a one-shot fitView (after auto-arrange). */
  fitTrigger: number;
  /**
   * Filled by the canvas with "where is the middle of what the owner is looking
   * at, in flow coordinates". The toolbar's Add button lives OUTSIDE the
   * ReactFlowProvider, so it cannot ask React Flow itself, and dropping a card
   * at flow (0,0) puts it wherever the board happens to have started.
   */
  anchorRef: React.RefObject<(() => { x: number; y: number }) | null>;
  onMoveCard: (cardId: string, position: { x: number; y: number }) => void;
  onConnectCards: (c: Connection) => void;
  onAddDraft: (draft: CardDraft, anchor: { x: number; y: number }) => void;
  onAddType: (type: BoardCardType, anchor: { x: number; y: number }) => void;
  onInk: (stroke: BoardAnnotation) => void;
  onDeleteCards: (cardIds: string[]) => void;
  onDeleteEdges: (edgeIds: string[]) => void;
  /** Anything that went wrong on a paste or a drop, said out loud. */
  onError: (message: string) => void;
}

function toNode(card: BoardCard): Node {
  return {
    id: card.id,
    type: 'boardCard',
    position: card.position,
    width: card.size.w,
    height: card.size.h,
    data: { card },
  };
}

/** Keep the live selection across a re-seed, so ticking a checkbox on a selected
 *  card does not take its resize handles away. Same idea as FlowCanvas's
 *  `carrySelection`, inlined because this spike owns no shared helper. */
function carrySelection(previous: Node[], next: Node[]): Node[] {
  const selected = new Set(previous.filter((n) => n.selected).map((n) => n.id));
  return next.map((n) => (selected.has(n.id) ? { ...n, selected: true } : n));
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`could not read ${file.name}`));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') { reject(new Error(`${file.name} did not read as a data url`)); return; }
      resolve(result);
    };
    reader.readAsDataURL(file);
  });
}

function BoardCanvasInner({
  board, annotating, inkColor, fitTrigger, anchorRef,
  onMoveCard, onConnectCards, onAddDraft, onAddType, onInk, onDeleteCards, onDeleteEdges, onError,
}: BoardCanvasProps) {
  const { screenToFlowPosition, fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [summonAt, setSummonAt] = useState<{ screen: { x: number; y: number }; flow: { x: number; y: number } } | null>(null);

  const seed = useMemo(() => board.cards.map(toNode), [board.cards]);
  const [nodes, setNodes, onNodesChange] = useNodesState(seed);
  useEffect(() => { setNodes((prev) => carrySelection(prev, seed)); }, [seed, setNodes]);

  const edges = useMemo<Edge[]>(
    () => board.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
      type: 'labeled',
      data: { label: e.label, autoEdit: e.label === '' },
    })),
    [board.edges],
  );

  /**
   * ONE-SHOT FIT AFTER AUTO-ARRANGE, and the two frames are the point.
   *
   * Straight from the deleted LearnCanvas, which documented why: after a re-lay
   * the node positions have changed but React Flow needs a frame to reconcile
   * them into its own store. One rAF reads stale bounds and clips the top row;
   * the first frame lets the store settle and the second fits the real layout.
   * Waiting on `nodesInitialized` rather than on the card array is what keeps it
   * from framing against zero-size nodes.
   */
  const pendingFit = useRef(false);
  useEffect(() => { pendingFit.current = true; }, [fitTrigger]);
  useEffect(() => {
    if (!pendingFit.current || !nodesInitialized) return;
    pendingFit.current = false;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        void fitView({ ...WHOLE_GRAPH_FIT, duration: prefersReducedMotion() ? 0 : WHOLE_GRAPH_FIT.duration });
      });
    });
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); };
  }, [nodesInitialized, seed, fitView]);

  /** Where a pasted card should land: the middle of what the owner is looking at. */
  const viewportAnchor = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) throw new Error('BoardCanvas: paste before the canvas was measured');
    return screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }, [screenToFlowPosition]);

  useEffect(() => {
    anchorRef.current = viewportAnchor;
    return () => { anchorRef.current = null; };
  }, [anchorRef, viewportAnchor]);

  const acceptImageFile = useCallback(async (file: File, anchor: { x: number; y: number }) => {
    const dataUrl = await readImageFile(file);
    onAddDraft(imageDraftFromDataUrl(dataUrl, file.name || 'pasted image'), anchor);
  }, [onAddDraft]);

  // PASTE IS THE PRIMARY GESTURE, so the listener is on the window rather than
  // on a focusable element -- requiring a click into the canvas first is exactly
  // the friction the board exists to remove. It steps aside for a real text
  // field, so editing a card's markdown still pastes into the textarea.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const data = event.clipboardData;
      if (!data) return;

      const imageItem = Array.from(data.items).find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      if (imageItem) {
        const file = imageItem.getAsFile();
        if (!file) { onError('The clipboard reported an image but handed over no file.'); return; }
        event.preventDefault();
        void acceptImageFile(file, viewportAnchor()).catch((err: unknown) => onError(String(err)));
        return;
      }

      const text = data.getData('text/plain');
      if (!text.trim()) return;
      event.preventDefault();
      try {
        onAddDraft(detectFromText(text), viewportAnchor());
      } catch (err) {
        onError(String(err));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [acceptImageFile, onAddDraft, onError, viewportAnchor]);

  const onDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    const anchor = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const file = Array.from(event.dataTransfer.files).find((f) => f.type.startsWith('image/'));
    if (file) {
      void acceptImageFile(file, anchor).catch((err: unknown) => onError(String(err)));
      return;
    }
    const text = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
    if (!text.trim()) { onError('That drop carried no image and no text.'); return; }
    try {
      onAddDraft(detectFromText(text), anchor);
    } catch (err) {
      onError(String(err));
    }
  }, [acceptImageFile, onAddDraft, onError, screenToFlowPosition]);

  return (
    <div
      ref={wrapperRef}
      className="relative h-full w-full"
      onDrop={onDrop}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_e, node) => onMoveCard(node.id, node.position)}
        onNodesDelete={(deleted) => onDeleteCards(deleted.map((n) => n.id))}
        onEdgesDelete={(deleted) => onDeleteEdges(deleted.map((e) => e.id))}
        onConnect={onConnectCards}
        // Every handle is a source; loose mode is what lets any side join any
        // other side, which is what a mind map needs and a pipeline does not.
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={!annotating}
        panOnDrag={!annotating}
        selectionOnDrag={false}
        onPaneContextMenu={(event) => {
          event.preventDefault();
          const e = event as React.MouseEvent;
          setSummonAt({
            screen: { x: e.clientX, y: e.clientY },
            flow: screenToFlowPosition({ x: e.clientX, y: e.clientY }),
          });
        }}
        fitView
        // The shared readable floor (lib/canvas-zoom.ts), so this canvas opens
        // the way the other two do rather than inventing a third answer.
        fitViewOptions={READABLE_FIT}
        minZoom={ABSOLUTE_MIN_ZOOM}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} className="opacity-40" />
        <Controls showInteractive={false} className="!border-[var(--border-default)] !bg-[var(--bg-secondary)]" />
        <MiniMap
          pannable
          zoomable
          style={{ width: 168, height: 108 }}
          maskColor="color-mix(in srgb, var(--bg-primary) 62%, transparent)"
          className="!bottom-3 !right-3 !rounded-lg !border !border-[var(--border-default)] !bg-[var(--bg-tertiary)]"
          nodeColor={(n) => getCardMeta((n.data as { card: BoardCard }).card.type)?.accent ?? 'var(--status-neutral)'}
        />
      </ReactFlow>

      <AnnotationLayer
        annotations={board.annotations}
        editable={annotating}
        color={inkColor}
        onCommit={onInk}
      />

      {summonAt && (
        <SummonMenu
          at={summonAt.screen}
          onPick={(type) => { onAddType(type, summonAt.flow); setSummonAt(null); }}
          onClose={() => setSummonAt(null)}
        />
      )}
    </div>
  );
}

/**
 * The board canvas. It NEVER switches on `card.type` -- every card goes through
 * the registry via `BoardCardNode` -- so a new card type needs no change here.
 */
export default function BoardCanvas(props: BoardCanvasProps) {
  return (
    <ReactFlowProvider>
      <BoardCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
