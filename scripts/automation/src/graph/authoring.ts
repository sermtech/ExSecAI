/**
 * The two-tier authoring shape: wiring is declared data, bodies are opaque code.
 *
 * Because the declaration IS data, code-to-graph needs no AST parsing at all --
 * importing the module and calling `buildGraph` yields the graph. That is the
 * whole point of bounding the wiring rather than the logic.
 *
 * Two holes found in the original sketch, both fixed here because the corpus
 * proves they are real:
 *
 *   - `after: string[]` could not express an input port. chain-thinker's Merge
 *     takes four edges across two inputs. A ref is now `{ from, port, input }`,
 *     with a bare string as shorthand for port 0 / input 0.
 *   - `using: { tool: X }` was single-valued. One node in the corpus receives
 *     three `ai_tool` edges. Roles are arrays.
 */

import type { Ctx } from './contracts.ts';
import type {
  AttachmentRole,
  Edge,
  Graph,
  GraphNode,
  NodeId,
  NodeKind,
} from './schema.ts';

/** `'x'` is shorthand for `{ from: 'x', port: 0, input: 0 }`. */
export type Ref = NodeId | { from: NodeId; port?: number; input?: number };

export type Using = Partial<Record<AttachmentRole, readonly NodeId[]>>;

export interface Options {
  readonly after?: readonly Ref[];
  readonly using?: Using;
  /** Node to route this step's failure to. Implies the node can fail. */
  readonly onError?: NodeId;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly outputs?: readonly string[];
  /** Host-side credential id. Never a secret. */
  readonly credential?: string;
  /**
   * `note` only: the nodes this note annotates. A note may not have edges, so
   * this is the only way it can say what it is about, and it is what keeps it
   * beside its subject in a rendered graph.
   */
  readonly covers?: readonly NodeId[];
}

export interface Decl extends Options {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly role?: AttachmentRole;
  readonly body?: Body;
}

export type Body = (ctx: Record<string, unknown>) => Promise<unknown>;

/**
 * A body's context, typed.
 *
 * `Body` takes `Record<string, unknown>` because the executor cannot know what
 * any particular body wants; every real body wants `Ctx`. One cast, defined once,
 * so eight automations do not each grow their own `asCtx` -- which is exactly
 * where two copies of a rule start disagreeing.
 */
export function ctxOf(ctx: Record<string, unknown>): Ctx {
  return ctx as unknown as Ctx;
}

/**
 * An input this body REQUIRES, or a throw naming what is missing.
 *
 * `Ctx.inputs` holds only DIRECT predecessors. Reading a node further upstream
 * yields `undefined`, and the natural `?? something` reflex turns that into a
 * confident, wrong answer -- which is what the first draft of
 * `morning-readiness.declared.ts` did, and what its live run caught. Fail fast:
 * if a body needs a value, the graph must have an edge carrying it, and the
 * absence of one is a wiring bug worth stopping for.
 */
export function requireInput(ctx: Record<string, unknown>, nodeId: NodeId): unknown {
  const value = ctxOf(ctx).inputs[nodeId];
  if (value === undefined) {
    throw new Error(
      `"${nodeId}" produced no input for this step. Ctx.inputs carries DIRECT ` +
      'predecessors only -- declare an edge from it in the `after` of this node.',
    );
  }
  return value;
}

/**
 * `google-all` answers either a bare array or `{ <key>: [...] }` under `data`,
 * per command.
 *
 * HERE RATHER THAN IN EACH TEMPLATE, for the same reason `ctxOf` is: a template
 * may import only from `../graph/`, because `new-automation.js` rewrites exactly
 * that specifier to `./engine.ts` when it copies one into a data root. So a
 * helper five templates need either lives here or lives five times -- and five
 * copies of "how do I read a google-all response" is how the copies start
 * disagreeing about a shape that only the CLI gets to decide.
 */
export function rowsOf<T = Record<string, unknown>>(out: unknown, key: string): readonly T[] {
  const data = (out as { data?: unknown })?.data;
  if (Array.isArray(data)) return data as T[];
  const nested = (data as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(nested) ? nested as T[] : [];
}

/** One field of a `rowsOf` row as a string; anything else reads as absent. */
export function textOf(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  return typeof value === 'string' ? value : '';
}

/** `google-all` answers `{status, data: {...}}`; `rowsOf` covers the list shape only. */
export function dataOf(out: unknown): Record<string, unknown> {
  const data = (out as { data?: unknown })?.data;
  return data !== null && typeof data === 'object' && !Array.isArray(data)
    ? data as Record<string, unknown>
    : {};
}

/** Cut at `chars`, and SAY so: a prompt that silently loses the tail reads as a whole message. */
export function truncate(text: string, chars: number): string {
  return text.length <= chars ? text : `${text.slice(0, chars)}\n[...truncated]`;
}

/**
 * A calendar event's `start` as a person reads it: "09:30" for a timed event, the
 * bare date for an all-day one.
 *
 * HERE FOR THE REASON `rowsOf` IS: two templates need it and a template may
 * import only from `../graph/`, so the alternative is two copies of a rule that
 * is subtle enough to get wrong once. `calendar-list` returns a full offset
 * instant for a timed event and a bare `YYYY-MM-DD` for an all-day one, and the
 * two are told apart by the `T`, NOT by parsing: `new Date('2026-09-10')`
 * succeeds and would silently render an all-day event at whatever hour UTC
 * midnight lands on locally.
 */
export function whenOf(start: string): string {
  if (!start) return '(no time)';
  if (!start.includes('T')) return start;
  const at = new Date(start);
  if (Number.isNaN(at.getTime())) return start;
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/**
 * Whether `HH:MM` (as minutes past midnight) falls inside "HH:MM-HH:MM".
 *
 * A window that wraps midnight is two ranges, and reading it as one is how a
 * 22:00-06:00 quiet period silently protects nothing. That rule is why this is
 * shared rather than copied: it is subtle, every quiet-hours automation needs
 * it, and a second copy is a second chance to get midnight wrong.
 */
export function insideWindow(minutes: number, window: string): boolean {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(window);
  if (!match) return false;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** n8n routes a node's failure out of output index 1. */
const ERROR_PORT = 1;

const make =
  (kind: NodeKind) =>
  (id: NodeId, options: Options = {}, body?: Body): Decl => ({ id, kind, ...options, body });

export const trigger = make('trigger');
export const step = make('step');
export const branch = make('branch');
export const merge = make('merge');
export const loop = make('loop');
export const subgraph = make('subgraph');
export const note = make('note');
/** Durable sleep. In 17.6% of the public template library, and a real runtime primitive. */
export const wait = make('wait');

/**
 * An attachment may itself consume attachments: in the corpus a Vector Store
 * Tool consumes a vector store, which consumes an embedding model. Omitting
 * `using` here silently dropped three edges, which is how the round trip caught
 * it.
 */
export function attachment(
  id: NodeId,
  role: AttachmentRole,
  config: Readonly<Record<string, unknown>> = {},
  options: { readonly using?: Using; readonly credential?: string } = {},
): Decl {
  return { id, kind: 'attachment', role, config, ...options };
}

export interface Workflow {
  readonly id: string;
  readonly label: string;
  readonly decls: readonly Decl[];
  readonly graph: Graph;
}

export function workflow(id: string, label: string, decls: readonly Decl[]): Workflow {
  return { id, label, decls, graph: buildGraph(id, label, decls) };
}

export function buildGraph(id: string, label: string, decls: readonly Decl[]): Graph {
  const nodes: GraphNode[] = decls.map((d) => ({
    id: d.id,
    kind: d.kind,
    label: d.id,
    canFail: d.onError !== undefined ? true : undefined,
    outputs: d.outputs,
    credential: d.credential,
    covers: d.covers,
    config: d.config,
  }));

  const edges: Edge[] = [];
  for (const d of decls) {
    for (const ref of d.after ?? []) {
      const r = typeof ref === 'string' ? { from: ref } : ref;
      edges.push({
        from: r.from,
        to: d.id,
        kind: 'main',
        port: r.port ?? 0,
        inputPort: r.input ?? 0,
      });
    }
    for (const [role, sources] of Object.entries(d.using ?? {})) {
      for (const from of sources ?? []) {
        edges.push({ from, to: d.id, kind: role as AttachmentRole, port: 0, inputPort: 0 });
      }
    }
    if (d.onError !== undefined) {
      edges.push({ from: d.id, to: d.onError, kind: 'error', port: ERROR_PORT, inputPort: 0 });
    }
  }

  return { id, label, nodes, edges };
}

/**
 * Order-insensitive comparison form. Two graphs describing the same wiring must
 * compare equal regardless of declaration order.
 */
export function canonical(graph: Graph) {
  return {
    nodes: [...graph.nodes]
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        canFail: n.canFail ?? false,
        credential: n.credential ?? null,
        // Sorted: which nodes a note annotates is a set, not a sequence.
        covers: [...(n.covers ?? [])].sort(),
        config: n.config ?? {},
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...graph.edges]
      .map((e) => `${e.from}\u0000${e.to}\u0000${e.kind}\u0000${e.port}\u0000${e.inputPort}`)
      .sort(),
  };
}

/**
 * Collapses attachment nodes that carry identical configuration into one.
 *
 * n8n requires a separate node per consumer, so chain-thinker has five
 * `lmChatOpenAi` nodes holding one identical model string. Code names the model
 * once and points five steps at it. That is a deliberate normalisation, not a
 * mismatch, and comparing across the boundary requires applying it to both sides.
 */
export function collapseAttachments(graph: Graph): Graph {
  // 1. Attachments carrying identical configuration are one thing wired twice.
  const merged = new Map<NodeId, NodeId>();
  const seen = new Map<string, NodeId>();
  for (const n of graph.nodes) {
    if (n.kind !== 'attachment') continue;
    const key = JSON.stringify(withoutN8nType(n.config));
    const first = seen.get(key);
    if (first) merged.set(n.id, first);
    else seen.set(key, n.id);
  }

  // A note may annotate an attachment (two do in the corpus), so `covers` has to
  // follow the same renaming as the edges or it would point at a deleted id.
  let nodes = remapCovers(graph.nodes.filter((n) => !merged.has(n.id)), merged);
  let edges = dedupe(graph.edges.map((e) => ({ ...e, from: merged.get(e.from) ?? e.from })));

  // 2. An attachment's identity is its role and its consumers, not the name a
  //    human or n8n happened to give it. Rename canonically so two graphs that
  //    wire the same thing compare equal across the code/n8n boundary.
  const roleOf = new Map<NodeId, string>();
  const consumers = new Map<NodeId, string[]>();
  for (const e of edges) {
    if (e.kind === 'main' || e.kind === 'error') continue;
    roleOf.set(e.from, e.kind);
    (consumers.get(e.from) ?? consumers.set(e.from, []).get(e.from)!).push(e.to);
  }

  const rename = new Map<NodeId, NodeId>();
  [...roleOf.keys()]
    .sort((a, b) => sortKey(a, roleOf, consumers).localeCompare(sortKey(b, roleOf, consumers)))
    .forEach((id, i) => rename.set(id, `${roleOf.get(id)}#${i}`));

  nodes = remapCovers(
    nodes.map((n) => (rename.has(n.id) ? { ...n, id: rename.get(n.id)!, label: rename.get(n.id)! } : n)),
    rename,
  );
  edges = dedupe(edges.map((e) => ({ ...e, from: rename.get(e.from) ?? e.from })));

  return { ...graph, nodes, edges };
}

function remapCovers(nodes: readonly GraphNode[], map: ReadonlyMap<NodeId, NodeId>): GraphNode[] {
  return nodes.map((n) =>
    n.covers === undefined ? n : { ...n, covers: [...new Set(n.covers.map((id) => map.get(id) ?? id))] },
  );
}

function sortKey(id: NodeId, roleOf: Map<NodeId, string>, consumers: Map<NodeId, string[]>) {
  return `${roleOf.get(id)}|${[...(consumers.get(id) ?? [])].sort().join(',')}`;
}

function dedupe(edges: readonly Edge[]): Edge[] {
  const unique = new Map(
    edges.map((e) => [`${e.from}|${e.to}|${e.kind}|${e.port}|${e.inputPort}`, e]),
  );
  return [...unique.values()];
}

function withoutN8nType(config: Readonly<Record<string, unknown>> | undefined) {
  const { n8nType: _ignored, ...rest } = (config ?? {}) as Record<string, unknown>;
  return rest;
}
