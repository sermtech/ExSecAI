/**
 * The mutations a card or an edge can ask for, passed by context rather than
 * through node/edge `data`.
 *
 * React Flow re-creates the node array whenever anything changes, so a callback
 * carried in `data` changes identity on every render and defeats the `memo` on
 * the node component. A context read is stable, and it also keeps the node's
 * `data` to what it really is: the card.
 */
import { createContext, useContext } from 'react';

import type { BoardCard } from './types';

export interface BoardActions {
  patchCardData: (cardId: string, patch: Record<string, unknown>) => void;
  deleteCard: (cardId: string) => void;
  editCard: (card: BoardCard) => void;
  /**
   * Position travels with the size because resizing from a TOP or LEFT handle
   * moves the card as well as growing it -- committing only the size snaps it
   * back to where it started the moment the board re-renders.
   */
  resizeCard: (
    cardId: string,
    size: { w: number; h: number },
    position: { x: number; y: number },
  ) => void;
  setEdgeLabel: (edgeId: string, label: string) => void;
  deleteEdge: (edgeId: string) => void;
}

const BoardActionsContext = createContext<BoardActions | null>(null);

export const BoardActionsProvider = BoardActionsContext.Provider;

/** Throws outside the provider: a card that silently cannot be edited is worse. */
export function useBoardActions(): BoardActions {
  const value = useContext(BoardActionsContext);
  if (!value) throw new Error('useBoardActions must be used inside BoardActionsProvider');
  return value;
}
