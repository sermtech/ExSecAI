/**
 * What each node EMITTED in one run, beside `run-record.json` as
 * `node-outputs.json`.
 *
 * The run record answers "what happened" -- status, timing, attempts -- and
 * never "with what data". That second question is how a graph editor is
 * actually used: open a node, see what came in and what went out. So this file
 * exists for a reader, and it is written by the executor itself so a run on
 * either host (the dashboard's workflows, the supervisor's tasks) gets it
 * without a second writer.
 *
 * NOT A REPLAY LOG. A value is SNAPSHOTTED: made JSON-safe and bounded. A body
 * may return a Map, an Error, a 2 MB email body or a cyclic object; writing
 * those verbatim would either lie (`JSON.stringify(new Map())` is `{}`) or blow
 * up the file. Every loss is SAID in the value -- a `$type`, a `$truncated`
 * count, a `[truncated N chars]` suffix -- so a reader never mistakes a cut
 * value for the whole one.
 *
 * Same durability rule as the run record: the whole file is rewritten
 * atomically on every settle, so a crash leaves the last complete account, and
 * a fatal failure writes its error BEFORE the executor throws.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Edge } from '../graph/schema.ts';
import { atomicWriteJson, nodeKey, type NodeKey, type NodeStatus } from './run-record.ts';

export const NODE_OUTPUTS_FILE = 'node-outputs.json';

/**
 * The bounds. Sized for reading, not for replay: 4,000 characters is a long
 * email body, 100 items is more rows than a panel shows, and eight levels is
 * deeper than any template's return value today.
 */
export const NODE_OUTPUT_LIMITS = {
  maxString: 4000,
  maxItems: 100,
  maxDepth: 8,
} as const;

export interface NodeOutputEntry {
  /** How the node ended. `blocked` / `skipped` carry no `output`. */
  outcome: NodeStatus;
  /** When this entry was written. A loop body node's LAST iteration wins. */
  at: string;
  /** The snapshotted value, or the snapshotted Error for `failed`. */
  output?: unknown;
  /**
   * How many items the node emitted, counted from the RAW value before it was
   * snapshotted: an array's length, `null` for `undefined`, else 1. Present only
   * for `ok` (a failure's Error and a blocked node's nothing are not counts).
   * The snapshot caps arrays at `NODE_OUTPUT_LIMITS.maxItems`, so a count taken
   * from `output` afterwards would lie past 100. ABSENT means "recorded before
   * counts existed" and is not the same as 0 -- readers must not coerce it.
   */
  items?: number | null;
  /**
   * `true` when this output came from a PINNED value (a preview replaced the body),
   * not from running the node. Stamped by the preview process after the run
   * (`supervisor/automation-pins.js#markPinnedOutputs`); absent everywhere else.
   */
  pinned?: true;
}

/** What an edge did once its source settled. Absent from the map = still pending. */
export type EdgeRunState = 'fired' | 'dead';

export interface NodeOutputs {
  runId: string;
  nodes: Record<NodeKey, NodeOutputEntry>;
  /**
   * Fired / dead per edge, keyed by `edgeRunKey`. Written by the executor itself
   * because "which port did the branch choose, did the loop finish, did the error
   * edge carry" is the executor's rule, and a reader re-deriving it would be a
   * second copy. Optional: files written before 2026-09-29 have none. For a loop
   * the state is the LAST pass's.
   */
  edges?: Record<string, EdgeRunState>;
}

/**
 * The key of one edge in `NodeOutputs.edges`:
 * `<from>><to>#<kind>:<port>:<inputPort>`, with both ends run through `nodeKey`
 * so a nested edge carries its subgraph's prefix exactly as node keys do. The
 * canvas draws top-level edges only, whose keys have no prefix. The client mirrors
 * this in `flow-graph.ts#edgeRunKey`; a drift test pins the two.
 */
export function edgeRunKey(prefix: string, edge: Edge): string {
  return `${nodeKey(prefix, edge.from)}>${nodeKey(prefix, edge.to)}#${edge.kind}:${edge.port}:${edge.inputPort}`;
}

export function nodeOutputsPath(dir: string): string {
  return join(dir, NODE_OUTPUTS_FILE);
}

/**
 * Open this run's file, or start one. A file written by a DIFFERENT run is not
 * reused -- the run record refuses that case already, and one directory holds
 * one run.
 */
export function loadOrCreateNodeOutputs(dir: string, runId: string): NodeOutputs {
  const file = nodeOutputsPath(dir);
  if (existsSync(file)) {
    const existing = JSON.parse(readFileSync(file, 'utf8')) as NodeOutputs;
    if (existing.runId === runId) return existing;
  }
  return { runId, nodes: {} };
}

/** Record one node's ending and write the whole file atomically. */
export function recordNodeOutput(
  dir: string,
  outputs: NodeOutputs,
  key: NodeKey,
  outcome: NodeStatus,
  value?: { readonly output: unknown },
): void {
  const entry: NodeOutputEntry = { outcome, at: new Date().toISOString() };
  if (value) {
    entry.output = snapshotValue(value.output);
    if (outcome === 'ok') entry.items = itemCount(value.output);
  }
  outputs.nodes[key] = entry;
  writeNodeOutputs(dir, outputs);
}

/** Array length, `null` when the node returned nothing, else 1 (one value). */
function itemCount(raw: unknown): number | null {
  if (raw === undefined) return null;
  return Array.isArray(raw) ? raw.length : 1;
}

/** Rewrite the whole file atomically. The edge writer and the node writer share it. */
export function writeNodeOutputs(dir: string, outputs: NodeOutputs): void {
  atomicWriteJson(nodeOutputsPath(dir), outputs);
}

/**
 * A JSON-safe, bounded copy of `value` that names every shape it had to change.
 *
 * `seen` holds the objects on the CURRENT path only, so a cycle is cut while a
 * value shared by two siblings is still shown in both places.
 */
export function snapshotValue(value: unknown, depth = 0, seen: Set<object> = new Set()): unknown {
  if (value === null) return null;
  if (value === undefined) return { $type: 'undefined' };
  if (typeof value === 'string') return clipString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : { $type: 'Number', value: String(value) };
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return { $type: 'BigInt', value: value.toString() };
  if (typeof value === 'symbol') return { $type: 'Symbol', value: value.toString() };
  if (typeof value === 'function') return { $type: 'Function', name: value.name || '(anonymous)' };

  const obj = value as object;
  if (seen.has(obj)) return { $type: 'Circular' };
  if (depth >= NODE_OUTPUT_LIMITS.maxDepth) return { $type: 'DepthLimit' };
  seen.add(obj);
  try {
    const next = (v: unknown) => snapshotValue(v, depth + 1, seen);

    if (obj instanceof Error) {
      const out: Record<string, unknown> = { $type: 'Error', name: obj.name, message: clipString(obj.message) };
      if (obj.stack) out['stack'] = clipString(obj.stack);
      if (obj.cause !== undefined) out['cause'] = next(obj.cause);
      return out;
    }
    if (obj instanceof Date) {
      return { $type: 'Date', iso: Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString() };
    }
    if (obj instanceof Map) {
      return { $type: 'Map', entries: clipList([...obj.entries()].map(([k, v]) => [next(k), next(v)])) };
    }
    if (obj instanceof Set) {
      return { $type: 'Set', values: clipList([...obj.values()].map(next)) };
    }
    if (Array.isArray(obj)) {
      return clipList(obj.slice(0, NODE_OUTPUT_LIMITS.maxItems + 1).map(next), obj.length);
    }

    const out: Record<string, unknown> = {};
    const keys = Object.keys(obj);
    for (const k of keys.slice(0, NODE_OUTPUT_LIMITS.maxItems)) out[k] = next((obj as Record<string, unknown>)[k]);
    if (keys.length > NODE_OUTPUT_LIMITS.maxItems) out['$truncatedKeys'] = keys.length - NODE_OUTPUT_LIMITS.maxItems;
    return out;
  } finally {
    seen.delete(obj);
  }
}

function clipString(s: string): string {
  const max = NODE_OUTPUT_LIMITS.maxString;
  return s.length <= max ? s : `${s.slice(0, max)}\n[truncated ${s.length - max} chars]`;
}

/** Keep the first `maxItems`, then one marker saying how many were dropped. */
function clipList(items: unknown[], total = items.length): unknown[] {
  const max = NODE_OUTPUT_LIMITS.maxItems;
  if (total <= max) return items;
  return [...items.slice(0, max), { $truncated: total - max }];
}
