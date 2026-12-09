import { getParentPath } from './file-utils';

/**
 * Where a drop lands, and which folder the browser has selected.
 *
 * Pure: the resolution rules are here so the tree explorer and the column view
 * cannot drift apart, and so the part worth testing needs no DOM.
 */

/** A row a drag is over: a tree/column entry, or null for empty panel space. */
export interface DropTargetNode {
  path: string;
  type: 'file' | 'directory';
}

/**
 * Directory an OS-file drop should upload into.
 *
 * - a DIRECTORY row -> that directory
 * - a FILE row      -> the file's parent directory (you meant "next to this")
 * - empty space     -> the currently selected folder ('' meaning the root)
 */
export function resolveDropDir(node: DropTargetNode | null, selectedDir: string): string {
  if (!node) return selectedDir;
  return node.type === 'directory' ? node.path : getParentPath(node.path);
}

/**
 * Folder a click on a row selects. Same rule as a drop target: clicking a file
 * selects the folder holding it, so the next drop lands beside that file.
 */
export function selectedDirForNode(node: DropTargetNode): string {
  return resolveDropDir(node, '');
}

/**
 * localStorage key for the selected folder. Each workspace keys separately --
 * two workspaces have unrelated trees, so sharing one selection would point a
 * drop at a folder that does not exist in the other.
 */
export function selectedDirKey(workspaceId?: string): string {
  return workspaceId ? `files.selectedDir.ws.${workspaceId}` : 'files.selectedDir.project';
}

/** Restored selection, or '' (the root) when this scope has never had one. */
export function loadSelectedDir(workspaceId?: string): string {
  return localStorage.getItem(selectedDirKey(workspaceId)) ?? '';
}

export function saveSelectedDir(dir: string, workspaceId?: string): void {
  localStorage.setItem(selectedDirKey(workspaceId), dir);
}
