// How the chat panel's two side panes sit beside the chat: pure, so the
// "below ~360px of chat an opened pane overlays instead of pushing" rule is
// tested directly (chat-pane-layout.test.ts) rather than guessed in JSX.
//
// Calm D11 (2026-10-27): there are no side rails any more. A closed pane takes
// no width; Chats opens from the header (Ctrl+B) and Files from the header or
// the kebab (Ctrl+Shift+E). Since 2026-10-28 a docked or floating panel wide
// enough for the navigator AND the chat shows the navigator beside it (owner
// request), so it stays open while switching chats.

/** The chat column never gets narrower than this because a pane PUSHED it. */
export const CHAT_MIN_WIDTH = 360;

export type PanePlacement = 'closed' | 'push' | 'overlay';

export interface PaneLayoutInput {
  panelWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  isMobile: boolean;
  /** Docked or floating: the navigator sits beside the chat when both fit and
   *  over it otherwise; the explorer always opens OVER the chat. Full screen
   *  lays both out as columns. */
  windowMode: boolean;
}

export interface PaneLayout {
  left: PanePlacement;
  right: PanePlacement;
  /** The chat column's width: what the header's collapse decision reads. */
  centerWidth: number;
}

/**
 * - A closed pane takes no width.
 * - On a phone an open pane is an overlay.
 * - Docked or floating: the navigator PUSHES while the chat keeps
 *   CHAT_MIN_WIDTH, else overlays; the explorer always overlays.
 * - Full screen: open panes PUSH the chat while it keeps
 *   CHAT_MIN_WIDTH; when both do not fit, the left (the navigator, the one you
 *   act from) keeps pushing if it fits alone and the right overlays; failing
 *   that both overlay.
 */
export function paneLayout(input: PaneLayoutInput): PaneLayout {
  const { panelWidth, leftOpen, rightOpen, leftWidth, rightWidth, isMobile, windowMode } = input;
  const base = Math.max(0, panelWidth);
  const overlayAll = (): PaneLayout => ({
    left: leftOpen ? 'overlay' : 'closed',
    right: rightOpen ? 'overlay' : 'closed',
    centerWidth: base,
  });
  if (isMobile) return overlayAll();
  const leftCost = leftOpen ? leftWidth : 0;
  const rightCost = rightOpen ? rightWidth : 0;
  const fits = (cost: number) => base - cost >= CHAT_MIN_WIDTH;

  if (windowMode) {
    const leftPushes = leftOpen && fits(leftCost);
    return {
      left: leftOpen ? (leftPushes ? 'push' : 'overlay') : 'closed',
      right: rightOpen ? 'overlay' : 'closed',
      centerWidth: base - (leftPushes ? leftCost : 0),
    };
  }

  if (fits(leftCost + rightCost)) {
    return {
      left: leftOpen ? 'push' : 'closed',
      right: rightOpen ? 'push' : 'closed',
      centerWidth: base - leftCost - rightCost,
    };
  }
  if (leftOpen && fits(leftCost)) {
    return { left: 'push', right: rightOpen ? 'overlay' : 'closed', centerWidth: base - leftCost };
  }
  return overlayAll();
}
