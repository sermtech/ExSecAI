import type { FileTreeNode } from '../../lib/types';
import { extOf } from '../../lib/file-types';

/**
 * Shared, pure file helpers used by both the tree explorer (FileTreePanel) and
 * the Finder-style column view (FilesColumnView). What KIND a file is, and its
 * icon, come from `lib/file-types.ts` -- the one table, mirrored from the
 * server -- and never from a set kept here.
 */

export { extOf };

/** Parent directory path (forward slashes), or '' for a top-level entry. */
export function getParentPath(filePath: string): string {
  const lastSlash = filePath.lastIndexOf('/');
  return lastSlash >= 0 ? filePath.substring(0, lastSlash) : '';
}

/** Human-readable byte size. Returns '--' when size is unknown. */
export function formatSize(bytes?: number): string {
  if (bytes == null) return '--';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Locale date-time, or '--' when unknown / unparseable. */
export function formatModified(iso?: string): string {
  if (!iso) return '--';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '--';
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
    ', ' + dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

const KIND_LABELS: Record<string, string> = {
  md: 'Markdown Document', markdown: 'Markdown Document', json: 'JSON', js: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript React', jsx: 'JavaScript React', py: 'Python',
  css: 'Stylesheet', scss: 'Stylesheet', html: 'HTML Document', pdf: 'PDF Document',
  csv: 'CSV Data', bat: 'Batch Script', sh: 'Shell Script', ps1: 'PowerShell Script',
  png: 'PNG Image', jpg: 'JPEG Image', jpeg: 'JPEG Image', gif: 'GIF Image', svg: 'SVG Image',
  webp: 'WebP Image', yml: 'YAML', yaml: 'YAML', xml: 'XML', sql: 'SQL',
};

/** Human-readable file kind for the Quick Look metadata panel. */
export function fileKind(node: Pick<FileTreeNode, 'name' | 'type'>): string {
  if (node.type === 'directory') return 'Folder';
  const ext = extOf(node.name);
  if (KIND_LABELS[ext]) return KIND_LABELS[ext];
  return ext ? `${ext.toUpperCase()} File` : 'File';
}

export type SortKey = 'name' | 'modified' | 'size' | 'type';
export type SortDir = 'asc' | 'desc';
export interface FileSort { key: SortKey; dir: SortDir }
export const DEFAULT_SORT: FileSort = { key: 'name', dir: 'asc' };

export const SORT_LABELS: Record<SortKey, string> = {
  name: 'Name',
  modified: 'Date modified',
  size: 'Size',
  type: 'Kind',
};

function byName(a: FileTreeNode, b: FileTreeNode): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Directories always group first; within each group, entries are ordered by the
 * chosen key and direction. Name is the stable tiebreaker so the order never
 * flickers. Directories have no size/modified, so those keys fall back to name
 * within the directory group. Pure + non-mutating.
 */
export function sortNodes(nodes: FileTreeNode[], sort: FileSort = DEFAULT_SORT): FileTreeNode[] {
  const factor = sort.dir === 'desc' ? -1 : 1;
  return [...nodes].sort((a, b) => {
    if ((a.type === 'directory') !== (b.type === 'directory')) {
      return a.type === 'directory' ? -1 : 1; // dirs first, independent of direction
    }
    let cmp = 0;
    switch (sort.key) {
      case 'modified': {
        const ta = a.modified ? Date.parse(a.modified) : 0;
        const tb = b.modified ? Date.parse(b.modified) : 0;
        cmp = ta - tb;
        break;
      }
      case 'size':
        cmp = (a.size ?? 0) - (b.size ?? 0);
        break;
      case 'type':
        cmp = extOf(a.name).localeCompare(extOf(b.name), undefined, { sensitivity: 'base' });
        break;
      case 'name':
      default:
        cmp = 0;
        break;
    }
    if (cmp === 0) cmp = byName(a, b); // stable tiebreaker
    return cmp * factor;
  });
}

/**
 * Index of the next entry whose name starts with `query` (case-insensitive),
 * searching forward from `fromIndex` and wrapping around. Returns -1 when no
 * entry matches. Drives type-ahead jump navigation.
 */
export function nextTypeaheadIndex(names: string[], query: string, fromIndex: number): number {
  if (!query) return -1;
  const q = query.toLowerCase();
  const n = names.length;
  for (let step = 1; step <= n; step++) {
    const i = (((fromIndex + step) % n) + n) % n;
    if (names[i].toLowerCase().startsWith(q)) return i;
  }
  return -1;
}
