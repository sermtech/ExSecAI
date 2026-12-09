/**
 * What a `{{ reference }}` may name, from where the node sits in the graph --
 * the data behind the "Insert reference" picker.
 *
 * ---------------------------------------------------------------------------
 * ONE RULE, MIRRORED FROM THE ENGINE
 * ---------------------------------------------------------------------------
 *
 * `scripts/automation/src/run/execute.ts#graphAncestry` decides which nodes a
 * node may read (`ancestorMap`) and which nodes sit in a loop body (`planLoops`).
 * The loader REFUSES a `{{ node }}` reference to a non-ancestor, so a picker that
 * offered one would hand the owner a reference the next save rejects. The client
 * cannot import the engine, so the rule is written ONCE here and pinned against
 * fixtures shaped like the engine's execute-scope tests (`references.test.ts`):
 *
 *   - flow edges are `main` and `error`; attachment edges carry no data;
 *   - a loop's body is the forward closure of its port-1 (`each`) edges,
 *     stopping at the loop; a BACK EDGE is a flow edge from a body node into
 *     the loop;
 *   - ancestors are the reverse closure over flow edges minus back edges.
 *
 * It is deliberately LENIENT where the engine THROWS (a nested loop, a body fed
 * from outside): an editor half-way through building a loop must still get a
 * list, and the loader is the gate that refuses the malformed shape.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS OFFERED, AND WHAT IS NOT
 * ---------------------------------------------------------------------------
 *
 * Only nodes the template grammar can NAME: an id that is a legal segment
 * (`[A-Za-z_][A-Za-z0-9_-]*`) and is not a reserved word. `review.model` or
 * `2nd-pass` cannot be written in a reference at all, so listing them would be
 * offering an unusable thing. Notes and attachments produce no output and the
 * loader refuses a reference to them.
 */

import type { AutomationRun, CatalogType, FlowEdge, FlowGraph, FlowNode } from './types';

/** The edge kinds that carry a value -- `execute.ts#flowEdges`. */
const FLOW_KINDS: ReadonlySet<string> = new Set(['main', 'error']);
/** A loop's per-item port -- `execute.ts#LOOP_EACH_PORT`. */
const LOOP_EACH_PORT = 1;

/** A legal reference segment -- `template.ts` `ID_START` then `ID_REST`. */
const SEGMENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** May this key or id be written as one segment of a reference? */
export const isSegment = (s: string): boolean => SEGMENT.test(s);

export interface Ancestry {
  /** Every node's ancestors, in no particular order. */
  ancestors: Map<string, string[]>;
  /** Node id -> the loop whose body it is in. */
  loopOf: Map<string, string>;
}

/** The engine's `graphAncestry`, leniently. See the file header. */
export function graphAncestry(graph: FlowGraph): Ancestry {
  const flow = graph.edges.filter((e) => FLOW_KINDS.has(e.kind));
  const byFrom = new Map<string, FlowEdge[]>();
  const byTo = new Map<string, FlowEdge[]>();
  for (const e of flow) {
    byFrom.set(e.from, [...(byFrom.get(e.from) ?? []), e]);
    byTo.set(e.to, [...(byTo.get(e.to) ?? []), e]);
  }

  const backEdges = new Set<FlowEdge>();
  const loopOf = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'loop') continue;
    const body = new Set<string>();
    const queue = (byFrom.get(node.id) ?? [])
      .filter((e) => e.kind === 'main' && e.port === LOOP_EACH_PORT)
      .map((e) => e.to);
    while (queue.length > 0) {
      const id = queue.pop() as string;
      if (id === node.id || body.has(id)) continue;
      body.add(id);
      for (const e of byFrom.get(id) ?? []) queue.push(e.to);
    }
    for (const id of body) if (!loopOf.has(id)) loopOf.set(id, node.id);
    for (const e of byTo.get(node.id) ?? []) if (body.has(e.from)) backEdges.add(e);
  }

  const ancestors = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const found = new Set<string>();
    const queue = [node.id];
    while (queue.length > 0) {
      for (const e of byTo.get(queue.pop() as string) ?? []) {
        if (backEdges.has(e) || found.has(e.from)) continue;
        found.add(e.from);
        queue.push(e.from);
      }
    }
    ancestors.set(node.id, [...found]);
  }
  return { ancestors, loopOf };
}

/** May `item` be written in this setting of this node? Inside a loop body, or where the node itself supplies one. */
export function itemAllowed(graph: FlowGraph, nodeId: string, settingKey: string | null, type: CatalogType | null): boolean {
  if (graphAncestry(graph).loopOf.has(nodeId)) return true;
  return settingKey !== null && (type?.itemSettings ?? []).includes(settingKey);
}

export interface FlattenLimits {
  maxDepth: number;
  maxPaths: number;
}

const DEFAULT_LIMITS: FlattenLimits = { maxDepth: 4, maxPaths: 40 };

const hasChildren = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : v !== null && typeof v === 'object' && Object.keys(v).length > 0;

/**
 * The reference paths inside a recorded value, breadth first so the shallow
 * fields survive the cap: `from`, `items[0]`, `items[0].name`. An array
 * contributes ONLY its first element (`[0]`) -- the rest have the same shape.
 * A key that is not a legal segment is skipped (it cannot be written). The
 * value itself is not listed; the caller lists the bare node.
 */
export function flattenPaths(value: unknown, limits: Partial<FlattenLimits> = {}): { paths: string[]; truncated: boolean } {
  const { maxDepth, maxPaths } = { ...DEFAULT_LIMITS, ...limits };
  const paths: string[] = [];
  let level: Array<{ path: string; value: unknown }> = [{ path: '', value }];
  for (let depth = 0; depth < maxDepth && level.length > 0; depth++) {
    const next: typeof level = [];
    for (const { path, value: v } of level) {
      const children: Array<[string, unknown]> = Array.isArray(v)
        ? (v.length > 0 ? [[`${path}[0]`, v[0]]] : [])
        : v !== null && typeof v === 'object'
          ? Object.entries(v as Record<string, unknown>)
            .filter(([k]) => SEGMENT.test(k))
            .map(([k, child]): [string, unknown] => [path === '' ? k : `${path}.${k}`, child])
          : [];
      for (const [childPath, child] of children) {
        if (paths.length >= maxPaths) return { paths, truncated: true };
        paths.push(childPath);
        next.push({ path: childPath, value: child });
      }
    }
    level = next;
  }
  // Anything still queued past the depth limit is a cut, not an absence.
  return { paths, truncated: level.some(({ value: v }) => hasChildren(v)) };
}

export interface ReferenceEntry {
  /** What is shown. */
  label: string;
  /** The reference WITHOUT braces, e.g. `review.summary` or `file "rules/x.md"`. */
  expr: string;
}

export interface ReferenceGroup {
  title: string;
  entries: ReferenceEntry[];
  /** Said when the list is cut short. */
  note?: string;
}

export interface ReferenceInput {
  graph: FlowGraph;
  /** The node whose setting is being edited. */
  nodeId: string;
  /** The setting being edited; null for an agent prompt. */
  settingKey: string | null;
  type: CatalogType | null;
  /** The selected run or preview. Its outputs supply field paths; null lists the nodes alone. */
  run: AutomationRun | null;
  /** Files in `rules/` and `templates/`, relative to the automation folder. */
  files: string[];
  /** `catalog.referenceRoots`. */
  roots: string[];
  /**
   * A run of this automation finished ok, so `previous.*` can resolve. The engine
   * hands a run `previous` only from the newest ok run in its slot
   * (`automation-run-folder.js#readPreviousOutputs`) and otherwise
   * `{{ previous.x }}` THROWS; listing it before then offers a reference that
   * fails the first time it runs.
   */
  hasPreviousRun: boolean;
}

const nameable = (n: FlowNode, roots: string[]): boolean =>
  n.kind !== 'note' && n.kind !== 'attachment' && SEGMENT.test(n.id) && !roots.includes(n.id);

function entriesFor(root: string, run: AutomationRun | null, id: string): { entries: ReferenceEntry[]; truncated: boolean } {
  const entry = run?.outputs?.nodes[id];
  const { paths, truncated } = entry !== undefined && 'output' in entry
    ? flattenPaths(entry.output)
    : { paths: [], truncated: false };
  return {
    entries: [
      { label: root, expr: root },
      ...paths.map((p) => ({ label: p, expr: `${root}${p.startsWith('[') ? '' : '.'}${p}` })),
    ],
    truncated,
  };
}

const CUT = 'Cut short; type the rest by hand.';

/**
 * What a field of `sourceId`'s recorded output is called in a reference written
 * in `nodeId`'s settings -- the ONE answer the node view's drag handles use, so a
 * dragged path can never name what the picker would not offer. Either the root
 * (`trigger` for the trigger node, the id for any other) or the reason it cannot
 * be referenced: the loader refuses a non-ancestor, an unwritable id, a note.
 */
export function referenceRootFor(
  graph: FlowGraph, nodeId: string, sourceId: string, roots: string[],
): { root: string } | { reason: string } {
  const source = graph.nodes.find((n) => n.id === sourceId);
  if (!source) return { reason: `${sourceId} is not a node of this graph.` };
  if (source.kind === 'trigger') return { root: 'trigger' };
  if (source.kind === 'note' || source.kind === 'attachment') {
    return { reason: 'Notes and attachments produce no output, so a reference to one is refused.' };
  }
  if (!(graphAncestry(graph).ancestors.get(nodeId) ?? []).includes(sourceId)) {
    return { reason: `${sourceId} does not run before ${nodeId} (a loop back edge feeds it, it does not precede it), so a reference to it is refused on save.` };
  }
  if (!nameable(source, roots)) {
    return { reason: `The id ${sourceId} cannot be written in a reference (letters, digits, _ and -, not starting with a digit, not a reserved word).` };
  }
  return { root: sourceId };
}

/** Every reference group the picker shows for one setting. */
export function referenceGroups(input: ReferenceInput): ReferenceGroup[] {
  const { graph, nodeId, settingKey, type, run, files, roots, hasPreviousRun } = input;
  const groups: ReferenceGroup[] = [];
  const { ancestors } = graphAncestry(graph);
  const trigger = graph.nodes.find((n) => n.kind === 'trigger');

  if (trigger) {
    const t = entriesFor('trigger', run, trigger.id);
    groups.push({ title: 'Trigger event', entries: t.entries, ...(t.truncated ? { note: CUT } : {}) });
  }

  const upstream = new Set(ancestors.get(nodeId) ?? []);
  for (const n of graph.nodes) {
    if (!upstream.has(n.id) || n.kind === 'trigger' || !nameable(n, roots)) continue;
    const e = entriesFor(n.id, run, n.id);
    groups.push({
      title: n.label && n.label !== n.id ? `${n.label} (${n.id})` : n.id,
      entries: e.entries,
      ...(e.truncated ? { note: CUT } : {}),
    });
  }

  if (itemAllowed(graph, nodeId, settingKey, type)) {
    groups.push({ title: 'Current item', entries: [{ label: 'item', expr: 'item' }] });
  }

  const dates = ['today', 'tomorrow', 'now'].filter((w) => roots.includes(w));
  if (dates.length > 0) groups.push({ title: 'Dates', entries: dates.map((w) => ({ label: w, expr: w })) });

  const folders = [
    ...(roots.includes('run') ? [{ label: 'run.folder', expr: 'run.folder' }] : []),
    ...(roots.includes('automation') ? [{ label: 'automation.folder', expr: 'automation.folder' }] : []),
  ];
  if (folders.length > 0) groups.push({ title: 'Folders', entries: folders });

  if (roots.includes('previous') && hasPreviousRun) {
    const prev = graph.nodes.filter((n) => nameable(n, roots));
    if (prev.length > 0) {
      groups.push({
        title: 'Last successful run',
        entries: prev.map((n) => ({ label: `previous.${n.id}`, expr: `previous.${n.id}` })),
      });
    }
  }

  const usable = files.filter((f) => f.startsWith('rules/') || f.startsWith('templates/'));
  if (roots.includes('file')) {
    // An empty group is still SHOWN, with the way to fill it: a picker without file entries and
    // without a word reads as "files cannot be referenced here", which is false.
    groups.push({
      title: 'File text',
      entries: usable.map((f) => ({ label: f, expr: `file "${f}"` })),
      ...(usable.length === 0 ? { note: 'No files in rules/ or templates/ yet. Make one in the Files tab.' } : {}),
    });
  }

  return groups;
}

/** `{{ expr }}` -- the text the picker inserts. */
export const referenceText = (expr: string): string => `{{ ${expr} }}`;

/** Put `text` over the selection `[start, end)` and say where the cursor goes. Out-of-range or reversed selections clamp to the value. */
export function insertAtCursor(value: string, start: number, end: number, text: string): { value: string; cursor: number } {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  return { value: value.slice(0, a) + text + value.slice(b), cursor: a + text.length };
}
