/**
 * The internal drag-and-drop contract for dragging a row OUT of a file browser
 * (the tree explorer and the Finder-style column view) and onto something that
 * understands file references -- a chat composer, a folder row, or the desktop.
 *
 * Pure: no React, no network, nothing touched but the DataTransfer handed in.
 */

/** Custom mime carrying the JSON payload. Anything else on the wire is not ours. */
export const FILE_DRAG_MIME = 'application/x-exsecai-file';

export interface FileDragPayload {
  scope: 'workspace' | 'project';
  /** Present only for scope 'workspace'. */
  workspaceId?: string;
  /** Path relative to the workspace root (or the project root for scope 'project'). */
  path: string;
  name: string;
  type: 'file' | 'directory';
  /**
   * The same entry's ABSOLUTE path on disk, present only when the tree knows its
   * root folder (a workspace tree; the client does not know the data root's).
   * A terminal types this one: a shell opened in a subfolder ("Open terminal
   * here") resolves a relative path against the wrong folder.
   */
  absolutePath?: string;
}

/**
 * `relPath` (forward slashes, as the file API answers it) under `rootDir`,
 * joined with the ROOT's own separator so a Windows directory yields a Windows
 * path. A trailing separator on the root is not doubled.
 */
export function absoluteDragPath(rootDir: string, relPath: string): string {
  const sep = rootDir.includes('\\') ? '\\' : '/';
  const root = rootDir.endsWith(sep) ? rootDir.slice(0, -1) : rootDir;
  return `${root}${sep}${relPath.split('/').join(sep)}`;
}

/**
 * Writes the payload for a dragstart. Also sets 'text/plain' to the path, so the
 * same drag works into a plain text field, an external editor, or any app that
 * only understands text.
 */
export function encodeFileDrag(dt: DataTransfer, payload: FileDragPayload): void {
  dt.setData(FILE_DRAG_MIME, JSON.stringify(payload));
  dt.setData('text/plain', payload.path);
}

/**
 * Reads the payload on drop.
 *
 * Returns null -- rather than throwing -- when the mime is absent, the JSON is
 * malformed, or a field is missing or of the wrong type. A null IS the signal
 * "this is not one of our drags": a drop handler sees every drag on its element,
 * including OS files and text selections from other pages, so an unrecognised
 * one is an ordinary outcome the caller must branch on, not an error condition.
 */
export function decodeFileDrag(dt: DataTransfer): FileDragPayload | null {
  const raw = dt.getData(FILE_DRAG_MIME);
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const p = parsed as Record<string, unknown>;
  if (p.scope !== 'workspace' && p.scope !== 'project') return null;
  if (p.type !== 'file' && p.type !== 'directory') return null;
  if (typeof p.path !== 'string' || p.path === '') return null;
  if (typeof p.name !== 'string' || p.name === '') return null;
  if (p.workspaceId !== undefined && typeof p.workspaceId !== 'string') return null;
  if (p.absolutePath !== undefined && (typeof p.absolutePath !== 'string' || p.absolutePath === '')) return null;

  const payload: FileDragPayload = { scope: p.scope, path: p.path, name: p.name, type: p.type };
  if (p.workspaceId !== undefined) payload.workspaceId = p.workspaceId;
  if (p.absolutePath !== undefined) payload.absolutePath = p.absolutePath;
  return payload;
}

/**
 * True when the drag carries our custom mime.
 *
 * Types-based on purpose: during dragover the browser blocks getData() (the
 * payload is only readable on drop), and dt.types is the one thing readable in
 * that phase -- so this is the check a dragover/dragenter handler must use to
 * decide whether to preventDefault and show a drop target.
 */
export function hasInternalFileDrag(dt: DataTransfer): boolean {
  return Array.from(dt.types).includes(FILE_DRAG_MIME);
}

/**
 * True when the drag carries OS files. The ONE definition -- `DropZone`,
 * `ContextDropZone`, `useOsFileDrop` and `useComposerDrop` all ask this
 * question and used to answer it themselves. Readable during dragover for the
 * same reason as above.
 *
 * A missing DataTransfer is "no files", not an error: a synthetic drag event
 * may carry none, and every caller was already treating that case as false.
 */
export function hasOsFiles(dt: DataTransfer | null | undefined): boolean {
  return Array.from(dt?.types ?? []).includes('Files');
}
