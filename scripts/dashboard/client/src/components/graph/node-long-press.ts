/**
 * Touch-and-hold on a graph node: the touch path to the node menu that a mouse
 * opens with a right-click (C-318). Sigma reports a touch as downNode / moveBody /
 * upNode and then a "tap", which becomes clickNode -- so the tap that ENDS a long
 * press must be swallowed, or it would select the node and close the menu it
 * just opened. Pure and timer-driven so it is testable without WebGL.
 */
export const LONG_PRESS_MS = 500;
/** Finger travel, px, still counted as holding still (a pan cancels). */
export const LONG_PRESS_TOLERANCE = 10;

export interface NodeLongPress {
  down: (nodeId: string, x: number, y: number) => void;
  move: (x: number, y: number) => void;
  up: () => void;
  cancel: () => void;
  /** True once after a long press fired: the caller drops that click. */
  consumeClick: () => boolean;
}

export function createNodeLongPress(onFire: (nodeId: string) => void): NodeLongPress {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let origin: { x: number; y: number } | null = null;
  let fired = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    origin = null;
  };

  return {
    down(nodeId, x, y) {
      clear();
      fired = false;
      origin = { x, y };
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        onFire(nodeId);
      }, LONG_PRESS_MS);
    },
    move(x, y) {
      if (!origin || !timer) return;
      if (Math.hypot(x - origin.x, y - origin.y) > LONG_PRESS_TOLERANCE) clear();
    },
    up() { clear(); },
    cancel() { clear(); fired = false; },
    consumeClick() {
      if (!fired) return false;
      fired = false;
      return true;
    },
  };
}
