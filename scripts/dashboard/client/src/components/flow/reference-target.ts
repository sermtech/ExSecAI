import { createContext } from 'react';

/**
 * The link between the node view's data panes (which offer fields) and the
 * settings form (which owns the text boxes). Neither imports the other: the
 * panes call `insert`, the template boxes `register` themselves when focused.
 *
 * - `insert` is the KEYBOARD (and touch) alternative to dragging: it puts the
 *   expression, without braces, into the template box that was focused last, at
 *   its remembered caret. `null` = no box has been focused, so the Insert
 *   buttons say so instead of doing nothing.
 * - `dragging` lights up the boxes that can take a drop while a field is in flight.
 *
 * The default (outside a node view) is inert, so a form rendered on its own -- the
 * canvas inspector -- behaves exactly as before.
 */
export interface ReferenceTarget {
  insert: ((expr: string) => void) | null;
  register: (insert: (expr: string) => void) => void;
  unregister: (insert: (expr: string) => void) => void;
  dragging: boolean;
  setDragging: (on: boolean) => void;
}

export const ReferenceTargetContext = createContext<ReferenceTarget>({
  insert: null,
  register: () => undefined,
  unregister: () => undefined,
  dragging: false,
  setDragging: () => undefined,
});
