/**
 * PERSISTENCE FOR SPIKE A: localStorage, and nothing else.
 *
 * No server route, no data root, no file on disk. That is the whole point of a
 * spike -- the question is whether the board FEELS right, and answering it must
 * not cost a schema, a store and an API surface that get thrown away.
 *
 * Two honest limits stated here rather than discovered later:
 *   - localStorage is per ORIGIN, and this app answers on four addresses
 *     (localhost, LAN, Tailscale, HTTPS). A board made on one is not on the
 *     others. That is a real defect for a real feature and an acceptable one for
 *     a spike.
 *   - The quota is about 5 MB. A pasted screenshot is stored as a base64 data
 *     url, so a handful of them can fill it. `saveBoard` reports that failure
 *     instead of swallowing it.
 */
import { demoBoard } from './demoBoard';
import type { Board } from './types';

export const STORAGE_KEY = 'exsecai.spike.board-flow.v1';

export class BoardStorageError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'BoardStorageError';
  }
}

function isBoard(value: unknown): value is Board {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  return b.schemaVersion === 1
    && Array.isArray(b.cards) && Array.isArray(b.edges) && Array.isArray(b.annotations);
}

/**
 * The stored board, or the demo board when nothing is stored.
 *
 * Throws on a stored value that is not a board. The page catches it and offers
 * "Reset board" -- a corrupt blob silently replaced by the demo would look like
 * the board had lost the owner's work on its own.
 */
export function loadBoard(): Board {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return demoBoard();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new BoardStorageError(`${STORAGE_KEY} holds text that is not JSON`, err);
  }
  if (!isBoard(parsed)) {
    throw new BoardStorageError(`${STORAGE_KEY} holds JSON that is not a v1 board`);
  }
  return parsed;
}

export function saveBoard(board: Board): void {
  const json = JSON.stringify(board);
  try {
    window.localStorage.setItem(STORAGE_KEY, json);
  } catch (err) {
    const kb = Math.round(json.length / 1024);
    throw new BoardStorageError(
      `localStorage refused ${kb} KB. Pasted images are stored inline as data urls; `
      + 'delete an image card or clear the board.',
      err,
    );
  }
}

export function forgetBoard(): void {
  window.localStorage.removeItem(STORAGE_KEY);
}
