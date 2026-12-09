import type { FileTreeNode } from '../../lib/types';

/**
 * Pure navigation model for the Finder-style column (Miller column) view.
 *
 * A `ColumnSelection` is the chain of nodes the user has drilled into, from the
 * top-level entry down. Children of each directory are fetched lazily by the
 * view (one `useFileTree(dirPath)` per column), so this module never touches the
 * network -- it only derives *which* columns to show and *what* is selected in
 * each, plus the transitions between selection states.
 */

export type ColumnSelection = FileTreeNode[];

export interface ColumnSpec {
  /** Directory whose children this column lists ('' = project root). */
  dirPath: string;
  /** Path of the selected child in this column, or null when nothing is chosen. */
  selectedPath: string | null;
}

export interface Crumb {
  name: string;
  path: string;
}

/**
 * Columns to render for a selection. Always starts with the root column; appends
 * one column per selected directory in the chain, and stops at a selected file
 * (a file is a leaf -- its preview replaces the would-be next column).
 */
export function columnsFromSelection(selection: ColumnSelection): ColumnSpec[] {
  const cols: ColumnSpec[] = [{ dirPath: '', selectedPath: selection[0]?.path ?? null }];
  for (let i = 0; i < selection.length; i++) {
    const node = selection[i];
    if (node.type !== 'directory') break;
    cols.push({ dirPath: node.path, selectedPath: selection[i + 1]?.path ?? null });
  }
  return cols;
}

/** The trailing node when it is a file (drives the Quick Look preview), else null. */
export function previewFileFromSelection(selection: ColumnSelection): FileTreeNode | null {
  const last = selection[selection.length - 1];
  return last && last.type === 'file' ? last : null;
}

/** Breadcrumb trail: a root crumb followed by one crumb per selected node. */
export function breadcrumbFromSelection(selection: ColumnSelection, rootLabel = 'Files'): Crumb[] {
  return [{ name: rootLabel, path: '' }, ...selection.map(n => ({ name: n.name, path: n.path }))];
}

/**
 * Selecting `node` in the column at `depth` truncates the chain to that depth and
 * appends the node. depth 0 = the root column, depth N = the column listing the
 * children of selection[N-1].
 */
export function selectAtDepth(selection: ColumnSelection, depth: number, node: FileTreeNode): ColumnSelection {
  return [...selection.slice(0, depth), node];
}

/** Drop the deepest selected node (go up one level). */
export function goUp(selection: ColumnSelection): ColumnSelection {
  return selection.slice(0, -1);
}

/** The directory listed by the deepest visible column (drives mobile + status bar). */
export function deepestDirPath(selection: ColumnSelection): string {
  const cols = columnsFromSelection(selection);
  return cols[cols.length - 1].dirPath;
}
