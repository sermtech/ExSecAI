/**
 * UNDO AND REDO OVER THE CANVAS'S EDITS (canvas slice 7, n8n's Ctrl+Z).
 *
 * The page's one draft (`draft-config.ts#GraphDraft`) is the state; this keeps the
 * steps that led to it. A DRAFT step remembers the whole draft before the edit
 * (`null` = nothing unsaved), so undo is a plain restore and every edit the draft
 * holds -- add, delete, connect, a setting -- undoes the same way. A MOVE step
 * remembers positions instead: a drag is saved to `layout.json` at once and is
 * never part of the draft, so undoing one hands the old positions back for the
 * page to draw and save.
 *
 * Pure and generic in the draft type, so a reducer can call it (StrictMode runs an
 * updater twice; nothing here has a side effect).
 */
export type Positions = Record<string, { x: number; y: number }>;

type Step<D> = { kind: 'draft'; draft: D } | { kind: 'move'; positions: Positions };

export interface EditHistory<D> {
  draft: D;
  past: Step<D>[];
  future: Step<D>[];
  /** The coalescing key of the last edit: typing into one field is ONE step. */
  lastKey: string | null;
}

export const EMPTY_HISTORY: EditHistory<null> = { draft: null, past: [], future: [], lastKey: null };

/** An edit to the draft. The same `key` as the edit before it extends that step instead of adding one. */
export function commitEdit<D>(h: EditHistory<D>, next: D, key?: string): EditHistory<D> {
  if (next === h.draft) return h;
  const extend = key !== undefined && key === h.lastKey && h.past.length > 0;
  return {
    draft: next,
    past: extend ? h.past : [...h.past, { kind: 'draft', draft: h.draft }],
    future: [],
    lastKey: key ?? null,
  };
}

/** A drag finished: `before` is where the moved nodes were. */
export function recordMove<D>(h: EditHistory<D>, before: Positions): EditHistory<D> {
  if (Object.keys(before).length === 0) return h;
  return { ...h, past: [...h.past, { kind: 'move', positions: before }], future: [], lastKey: null };
}

/**
 * A Tidy placed every node (and saved at once, with its own Undo button): the move
 * steps' positions predate it, and undoing one would drop a node from before the
 * Tidy onto the tidied layout. Draft steps never touch positions, so they stay.
 */
export function forgetMoves<D>(h: EditHistory<D>): EditHistory<D> {
  const isDraft = (s: Step<D>) => s.kind === 'draft';
  if (h.past.every(isDraft) && h.future.every(isDraft)) return h;
  return { ...h, past: h.past.filter(isDraft), future: h.future.filter(isDraft) };
}

/** The history after the step, and positions to apply when the step was a move. */
export interface StepResult<D> {
  history: EditHistory<D>;
  positions: Positions | null;
}

function step<D>(h: EditHistory<D>, from: 'past' | 'future', now: Positions): StepResult<D> {
  const stack = h[from];
  const top = stack[stack.length - 1];
  if (!top) return { history: h, positions: null };
  const rest = stack.slice(0, -1);
  // What to push on the OTHER stack: the state this step replaces.
  const back: Step<D> = top.kind === 'draft'
    ? { kind: 'draft', draft: h.draft }
    : { kind: 'move', positions: Object.fromEntries(Object.keys(top.positions).flatMap((id) => (now[id] ? [[id, now[id]]] : []))) };
  const other = from === 'past' ? h.future : h.past;
  const draft = top.kind === 'draft' ? top.draft : h.draft;
  const history: EditHistory<D> = from === 'past'
    ? { draft, past: rest, future: [...other, back], lastKey: null }
    : { draft, past: [...other, back], future: rest, lastKey: null };
  return { history, positions: top.kind === 'move' ? top.positions : null };
}

/** `now`: where the canvas draws every node, so a move's redo knows where to go back to. */
export function undoEdit<D>(h: EditHistory<D>, now: Positions): StepResult<D> {
  return step(h, 'past', now);
}

export function redoEdit<D>(h: EditHistory<D>, now: Positions): StepResult<D> {
  return step(h, 'future', now);
}

const NOT_THE_CANVAS = 'input, textarea, select, [contenteditable="true"], [role="textbox"], .nokey, [role="dialog"], [data-chat-panel-open]';

/**
 * Ctrl+Z undo; Ctrl+Shift+Z and Ctrl+Y redo (Cmd on a Mac). Never inside a text
 * field: there the browser's own text undo is what the keys mean. That includes
 * Monaco, which types through an EditContext div (`role=textbox`, inside the node
 * view's `.nokey`), and any dialog or the chat panel over the canvas.
 */
export function undoKeyAction(e: {
  key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: unknown;
}): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const t = e.target as { closest?: (sel: string) => unknown } | null;
  if (t && typeof t.closest === 'function' && t.closest(NOT_THE_CANVAS)) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}
