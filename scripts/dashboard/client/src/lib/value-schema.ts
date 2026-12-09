/**
 * A recorded node value as a FIELD LIST (schema view) and as a TABLE, the two
 * shapes n8n's node view offers beside the raw tree.
 *
 * Pure. It reads the snapshot markers the executor writes
 * (`scripts/automation/src/run/node-outputs.ts`: `{$type: 'Map'|'Set'|'Error'|
 * 'Date'|...}`, `{$truncated: n}`, `$truncatedKeys`) the way `DataView` does, so
 * a cut value is never described as a whole one and an Error is never described
 * as an object with a `message` key.
 *
 * Paths are kept as SEGMENTS, not text. Turning them into a `{{ reference }}` is
 * `lib/reference-drag.ts#pathToExpr`, which applies the grammar `flattenPaths`
 * uses; this file never writes reference text.
 */

import { isSegment } from './references';

export type Seg = string | number;

export interface SchemaRow {
  /** Path from the node's value; `[]` is the value itself. */
  segments: Seg[];
  /** Last key, `[n]` for an index, `(value)` for the root. */
  key: string;
  depth: number;
  type: string;
  /** A short rendering of a leaf; null for containers. */
  sample: string | null;
  /** Length of an array, key count of an object, size of a Map or Set. */
  count: number | null;
  /** False when this key cannot be written in a reference. */
  writable: boolean;
}

export interface Schema {
  rows: SchemaRow[];
  /** More fields exist than rows are listed. */
  truncated: boolean;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);

interface Shape {
  type: string;
  sample: string | null;
  count: number | null;
  /** Children to descend into. Map, Set, Error and markers are leaves. */
  children: Array<[Seg, unknown]>;
}

const clip = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ');
  return one.length > n ? `${one.slice(0, n)}...` : one;
};

/** What one value is, reading the snapshot markers. */
export function shapeOf(v: unknown): Shape {
  if (v === null) return { type: 'null', sample: 'null', count: null, children: [] };
  if (typeof v === 'string') return { type: 'string', sample: clip(v, 60), count: null, children: [] };
  if (typeof v === 'number') return { type: 'number', sample: String(v), count: null, children: [] };
  if (typeof v === 'boolean') return { type: 'boolean', sample: String(v), count: null, children: [] };
  if (Array.isArray(v)) {
    // Only the first element: the rest have its shape (flattenPaths does the same).
    return { type: 'array', sample: null, count: v.length, children: v.length > 0 ? [[0, v[0]]] : [] };
  }
  if (isRec(v)) {
    if (typeof v['$truncated'] === 'number') {
      return { type: 'truncated', sample: `${v['$truncated']} more dropped`, count: null, children: [] };
    }
    const t = v['$type'];
    if (t === 'Map' && Array.isArray(v['entries'])) return { type: 'Map', sample: null, count: v['entries'].length, children: [] };
    if (t === 'Set' && Array.isArray(v['values'])) return { type: 'Set', sample: null, count: v['values'].length, children: [] };
    if (t === 'Error') return { type: 'Error', sample: clip(String(v['message'] ?? ''), 60), count: null, children: [] };
    if (t === 'Date') return { type: 'Date', sample: String(v['iso']), count: null, children: [] };
    if (typeof t === 'string') return { type: t, sample: null, count: null, children: [] };
    const keys = Object.keys(v).filter((k) => k !== '$truncatedKeys');
    return { type: 'object', sample: null, count: keys.length, children: keys.map((k): [Seg, unknown] => [k, v[k]]) };
  }
  return { type: typeof v, sample: clip(String(v), 60), count: null, children: [] };
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_ROWS = 300;

/** The value's fields, depth first in reading order. */
export function schemaOf(value: unknown, limits: { maxDepth?: number; maxRows?: number } = {}): Schema {
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxRows = limits.maxRows ?? DEFAULT_MAX_ROWS;
  const rows: SchemaRow[] = [];
  let truncated = false;

  const visit = (v: unknown, segments: Seg[], depth: number, writable: boolean): void => {
    if (rows.length >= maxRows) { truncated = true; return; }
    const shape = shapeOf(v);
    const last = segments[segments.length - 1];
    rows.push({
      segments,
      key: last === undefined ? '(value)' : typeof last === 'number' ? `[${last}]` : last,
      depth,
      type: shape.type,
      sample: shape.sample,
      count: shape.count,
      writable,
    });
    // An unwritable key hides everything under it: no path through it can be typed.
    if (!writable) return;
    if (depth >= maxDepth) { if (shape.children.length > 0) truncated = true; return; }
    for (const [seg, child] of shape.children) {
      visit(child, [...segments, seg], depth + 1, typeof seg === 'number' || isSegment(seg));
    }
  };
  visit(value, [], 0, true);
  return { rows, truncated };
}

export interface TableModel {
  columns: string[];
  /** `index` is the element's position in the array, which is what a reference addresses. */
  rows: Array<{ index: number; cells: Rec }>;
  /** Elements in the array. */
  total: number;
  columnsTruncated: boolean;
}

const isPlainRecord = (v: unknown): v is Rec => isRec(v) && shapeOf(v).type === 'object';

/**
 * An array of records as rows and columns, or null when the value is not one.
 * Columns are the union of keys in first-seen order; a non-record element is
 * skipped (it has no columns) but the others keep their own index.
 */
export function tableOf(value: unknown, limits: { maxRows?: number; maxColumns?: number } = {}): TableModel | null {
  if (!Array.isArray(value)) return null;
  const maxRows = limits.maxRows ?? 50;
  const maxColumns = limits.maxColumns ?? 30;
  const records = value.map((el, index) => ({ el, index })).filter(({ el }) => isPlainRecord(el));
  if (records.length === 0) return null;
  const shown = records.slice(0, maxRows);
  const columns: string[] = [];
  let columnsTruncated = false;
  for (const { el } of shown) {
    for (const k of Object.keys(el as Rec)) {
      if (k === '$truncatedKeys' || columns.includes(k)) continue;
      if (columns.length >= maxColumns) { columnsTruncated = true; continue; }
      columns.push(k);
    }
  }
  return {
    columns,
    rows: shown.map(({ el, index }) => ({ index, cells: el as Rec })),
    total: value.length,
    columnsTruncated,
  };
}

/** A cell, compact. */
export function cellText(v: unknown): string {
  const shape = shapeOf(v);
  if (shape.sample !== null) return shape.sample;
  if (shape.type === 'array') return `[${shape.count} item${shape.count === 1 ? '' : 's'}]`;
  if (shape.type === 'object') return `{${shape.count} key${shape.count === 1 ? '' : 's'}}`;
  return shape.count !== null ? `${shape.type} (${shape.count})` : `<${shape.type}>`;
}
