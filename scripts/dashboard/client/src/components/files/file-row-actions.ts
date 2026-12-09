import { Plus, FolderPlus, FileArchive, TerminalSquare, Download, Pencil, Trash2 } from 'lucide-react';
import type { FileTreeNode } from '../../lib/types';
import type { ListRowAction } from '../ui/OverflowMenu';
import { getParentPath } from './file-utils';

/**
 * ONE action list per file row, rendered two ways: the right-click menu (a
 * mouse) and the row's "..." (a finger -- iOS never sends `contextmenu` from a
 * tap, so a right-click-only action is unreachable on a phone). Both views
 * (FileTreePanel, FilesColumnView) build their rows' actions here, so the two
 * menus cannot drift. Pinned by `file-row-actions.test.tsx`.
 */
export type FileRowAction = ListRowAction & { separatorBefore?: boolean };

export interface FileRowHandlers {
  newFile: (base: string) => void;
  newFolder: (base: string) => void;
  download: (node: FileTreeNode) => void;
  downloadZip: (node: FileTreeNode) => void;
  rename: (node: FileTreeNode) => void;
  remove: (node: FileTreeNode) => void;
  /** Optional: only callers that can open a terminal pass it (folders only). */
  openTerminalHere?: (dir: string) => void;
}

export function fileRowActions(node: FileTreeNode, h: FileRowHandlers): FileRowAction[] {
  const isDir = node.type === 'directory';
  const base = isDir ? node.path : getParentPath(node.path);
  const list: FileRowAction[] = [];
  if (isDir) {
    list.push(
      { label: 'New file', icon: Plus, onSelect: () => h.newFile(base) },
      { label: 'New folder', icon: FolderPlus, onSelect: () => h.newFolder(base) },
      { label: 'Download as zip', icon: FileArchive, onSelect: () => h.downloadZip(node) },
    );
    const openTerminalHere = h.openTerminalHere;
    if (openTerminalHere) list.push({ label: 'Open terminal here', icon: TerminalSquare, onSelect: () => openTerminalHere(node.path) });
  } else {
    list.push({ label: 'Download', icon: Download, onSelect: () => h.download(node) });
  }
  list.push(
    { label: 'Rename', icon: Pencil, onSelect: () => h.rename(node), separatorBefore: isDir },
    { label: `Delete ${isDir ? 'folder' : 'file'}`, icon: Trash2, onSelect: () => h.remove(node), danger: true },
  );
  return list;
}
