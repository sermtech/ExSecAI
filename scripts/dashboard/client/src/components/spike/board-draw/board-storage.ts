// localStorage persistence for the board spike. No server, no API, no route --
// this spike is not allowed to touch the dashboard's own drawings store, and the
// owner should be able to throw the whole thing away by clearing one key.
//
// Fail fast, visibly: a corrupt value THROWS rather than quietly resetting to an
// empty board, because "my board vanished and nothing said why" is the worst
// outcome a persistence layer can produce. The page catches, shows the message,
// and offers the reset.
import type { DrawingScene } from '../../../lib/types/lesson';

export const STORAGE_KEY = 'exsecai.spike.board-draw.v1';

export class BoardStorageError extends Error {
  readonly quotaExceeded: boolean;
  constructor(message: string, quotaExceeded: boolean) {
    super(message);
    this.name = 'BoardStorageError';
    this.quotaExceeded = quotaExceeded;
  }
}

export function loadBoard(): DrawingScene | null {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new BoardStorageError(
      `The saved board in localStorage["${STORAGE_KEY}"] is not valid JSON: ${(err as Error).message}`,
      false,
    );
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as DrawingScene).elements)) {
    throw new BoardStorageError(
      `The saved board in localStorage["${STORAGE_KEY}"] is not an Excalidraw scene (no elements[]).`,
      false,
    );
  }
  return parsed as DrawingScene;
}

/**
 * Write, or throw a BoardStorageError naming the wall that was hit.
 *
 * The quota is the reason this spike has a size gauge at all. Bisected in
 * Chromium on 2026-09-19: the largest value that stores under this key is
 * 5,242,368 characters -- within 512 bytes of the server's own 5 MiB scene cap,
 * so a board that would be refused by drawings-store.js is also a board this
 * page can no longer save.
 */
export function saveBoard(scene: DrawingScene): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(scene));
  } catch (err) {
    const quota = err instanceof DOMException
      && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    throw new BoardStorageError(
      quota
        ? 'localStorage is full -- this board is past the ~5 MB per-origin quota and is NO LONGER BEING SAVED. Delete an image and it will save again.'
        : `Could not save the board: ${(err as Error).message}`,
      quota,
    );
  }
}

export function clearBoard(): void {
  window.localStorage.removeItem(STORAGE_KEY);
}
