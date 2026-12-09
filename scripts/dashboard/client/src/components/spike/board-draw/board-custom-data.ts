// What makes an Excalidraw scene more than a picture: `customData`, the one
// field on every element that the editor round-trips untouched.
//
// Without it a link card is "a rectangle with a link" and a note is "a rectangle
// with text" -- indistinguishable to anything that reads the file later, which
// is the whole objection to using a drawing tool as a thinking tool. With it the
// structure survives: an agent (or the workspace Draw panel, or excalidraw.com)
// can open the same .excalidraw file and still know which boxes were articles.
//
// Namespaced under one key so it cannot collide with anything else that writes
// customData into the same scene.
import type { BoardKind } from './board-types';

export const BOARD_NAMESPACE = 'exsecaiBoard';

export interface BoardTag {
  kind: BoardKind;
  /** epoch ms, so a later reader can sort a board by when thinking happened. */
  createdAt: number;
  title?: string;
  url?: string;
}

const KINDS: ReadonlySet<string> = new Set<BoardKind>(['note', 'link-card', 'video']);

/** The customData payload to spread onto an element skeleton. */
export function boardTag(tag: BoardTag): { customData: Record<string, BoardTag> } {
  return { customData: { [BOARD_NAMESPACE]: tag } };
}

/**
 * Read the tag back off an element, or null.
 *
 * Strict on the way in: an element from a foreign scene may carry anything at
 * all under customData, so an unknown `kind` reads as untagged rather than as a
 * board item with a shape nothing else handles.
 */
export function readBoardTag(element: unknown): BoardTag | null {
  if (!element || typeof element !== 'object') return null;
  const custom = (element as { customData?: unknown }).customData;
  if (!custom || typeof custom !== 'object') return null;
  const tag = (custom as Record<string, unknown>)[BOARD_NAMESPACE];
  if (!tag || typeof tag !== 'object') return null;

  const { kind, createdAt, title, url } = tag as Record<string, unknown>;
  if (typeof kind !== 'string' || !KINDS.has(kind)) return null;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;

  return {
    kind: kind as BoardKind,
    createdAt,
    ...(typeof title === 'string' ? { title } : {}),
    ...(typeof url === 'string' ? { url } : {}),
  };
}

/**
 * How many of each kind the board holds. Deleted elements are skipped -- an
 * Excalidraw scene keeps tombstones, and counting them would make the readout
 * climb while the canvas emptied.
 */
export function countByKind(elements: readonly unknown[]): Record<BoardKind, number> {
  const counts: Record<BoardKind, number> = { note: 0, 'link-card': 0, video: 0 };
  for (const element of elements) {
    if ((element as { isDeleted?: boolean } | null)?.isDeleted) continue;
    const tag = readBoardTag(element);
    if (tag) counts[tag.kind] += 1;
  }
  return counts;
}
