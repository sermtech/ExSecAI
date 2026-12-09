/**
 * Ctrl/shift multi-selection of FILE rows inside one column of the Finder-style
 * column view, for bulk actions ("Download selected").
 *
 * Pure. Directories never join a selection -- clicking one is navigation, and a
 * bulk download of a folder is the folder zip, a different action.
 */

export interface MultiSelectRow {
  path: string;
  type: 'file' | 'directory';
}

export interface MultiSelection {
  /** Directory whose column owns this selection; a click elsewhere restarts it. */
  dirPath: string;
  /** Selected file paths, in the order the rows are listed. */
  paths: string[];
  /** Row index a shift-click extends from. */
  anchor: number;
}

/** Null when nothing is selected, so "no selection" has exactly one shape. */
type Sel = MultiSelection | null;

function fileAt(rows: MultiSelectRow[], index: number): MultiSelectRow | null {
  const row = rows[index];
  return row && row.type === 'file' ? row : null;
}

/** Ctrl/Cmd-click: add or remove one file. */
export function toggleSelection(prev: Sel, dirPath: string, rows: MultiSelectRow[], index: number): Sel {
  const row = fileAt(rows, index);
  if (!row) return prev;

  const carried = prev && prev.dirPath === dirPath ? prev.paths : [];
  const paths = carried.includes(row.path)
    ? carried.filter(p => p !== row.path)
    : [...carried, row.path];

  return paths.length ? { dirPath, paths, anchor: index } : null;
}

/** Shift-click: select every file between the anchor and this row, inclusive. */
export function extendSelection(prev: Sel, dirPath: string, rows: MultiSelectRow[], index: number): Sel {
  const row = fileAt(rows, index);
  if (!row) return prev;

  const anchor = prev && prev.dirPath === dirPath ? prev.anchor : index;
  const lo = Math.min(anchor, index);
  const hi = Math.max(anchor, index);
  const paths = rows.slice(lo, hi + 1).filter(r => r.type === 'file').map(r => r.path);

  return { dirPath, paths, anchor };
}
