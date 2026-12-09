/**
 * The graph schema.
 *
 * Every shape here is justified by a count in
 * `.references/2026-09-08-graph-vocabulary-survey.md`, taken from the 17 real
 * workflows in `n8n workflow export (not shipped)`. Nothing is here speculatively; if you
 * add to this file, add the observation that forced it.
 *
 * The two load-bearing decisions:
 *
 *   1. An edge is a record, not a string. 61 of 205 real edges (30%) are not
 *      data flow at all -- they are configuration bound to a node by ROLE. And
 *      18 edges leave their source on a port above 0 (an If's false branch).
 *      A `deps: string[]` model cannot express either.
 *
 *   2. Node kind and edge kind are separate axes. A model attachment is a node
 *      of kind `attachment` joined by an edge of kind `model`.
 */

export type NodeId = string;

/**
 * Attachment roles, one per non-`main` connection kind observed in the corpus.
 * These bind configuration to a node; they never carry data between steps.
 */
export type AttachmentRole =
  | 'model'
  | 'tool'
  | 'memory'
  | 'vectorStore'
  | 'embedding'
  | 'outputParser';

/**
 * `error` is its own kind, not a port quirk. In n8n any node can be given a
 * second output with `onError: 'continueErrorOutput'`, and 6 of the corpus's 18
 * port-above-0 edges are exactly that -- every expensive step in the lecture-pack
 * workflow routes its failure to one handler. Folding those into `main` would
 * draw a failure path as if it were the happy path.
 */
export type EdgeKind = 'main' | 'error' | AttachmentRole;

/**
 * The nine kinds, AS DATA.
 *
 * A bare `type` union is invisible at runtime, and two readers now need the list
 * at runtime: `graph-file.ts`, which validates a hand-written `graph.json`, and
 * the JSON Schema's drift guard, which compares its `enum` against this. A
 * validator that cannot enumerate the kinds has to hard-code them, which is the
 * second copy the root rail warns about.
 *
 * `note` carries no execution semantics -- it is the single most common node
 * type in the corpus (55 of 281) and exists so a rendered graph can show the
 * author's own annotations.
 */
export const NODE_KINDS = [
  'trigger',
  'step',
  'branch',
  'merge',
  'subgraph',
  'loop',
  'wait',
  'attachment',
  'note',
] as const;

export type NodeKind = (typeof NODE_KINDS)[number];

/** Where this node came from in the canonical source. Enables code<->graph navigation. */
export interface SourceSpan {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** Bounds of `GraphNode.retry`. One definition: the parser, the JSON Schema test and the client mirror read these. */
export const RETRY_MAX_LIMIT = 5;
export const RETRY_WAIT_MS_LIMIT = 60_000;
export const RETRY_KINDS: readonly NodeKind[] = ['step', 'branch'];

export interface NodeRetry {
  /** Extra attempts after the first. Integer 1..RETRY_MAX_LIMIT. */
  readonly max: number;
  /** Pause between attempts in ms. Integer 0..RETRY_WAIT_MS_LIMIT. */
  readonly waitMs: number;
}

export interface GraphNode {
  readonly id: NodeId;
  readonly kind: NodeKind;
  /**
   * The node's BEHAVIOUR (n8n's `type`), where `kind` is its STRUCTURE. Only a
   * `step`, `branch` or `loop` may carry one. The parser accepts any well-formed
   * name and does not know which exist; the host loader refuses an unknown type.
   */
  readonly type?: string;
  readonly label: string;
  /** Named output ports. Only `branch` and `loop` nodes declare more than one. */
  readonly outputs?: readonly string[];
  /** Node routes its own failure to an `error` edge instead of aborting the run. */
  readonly canFail?: boolean;
  /**
   * Try the body again on failure. Only a `step` or `branch` may carry it (a
   * `subgraph` has its own `config.retry`, see `SubgraphPolicy`).
   *
   * `max` is the EXTRA attempts after the first (1..5); `waitMs` is the pause
   * between attempts (0..60000), cut short by a run stop. The executor wraps only
   * the body call, so `canFail` and an error edge apply once the budget is spent.
   * Whether a node may retry AT ALL is the host's load-time check: a retry after a
   * timeout that actually succeeded must not do a write twice.
   */
  readonly retry?: NodeRetry;
  /**
   * Host-side credential id. 46 of the corpus's 281 nodes carry one (21 openAiApi,
   * 17 ollamaApi, 4 googleDriveOAuth2Api, 2 groqApi, 1 stripeApi, 1 gmailOAuth2),
   * and every output the owner uses needs one. The secret itself never lives here.
   */
  readonly credential?: string;
  /**
   * For a `note` only: the nodes this note annotates.
   *
   * n8n stores a sticky as a canvas rectangle, and 36 of the corpus's 55 notes
   * physically sit on top of at least one node (75 note-node pairs). That
   * geometry is the author's intent, but IMPORTING the coordinates was rejected
   * -- layout is derived here. So the rectangle is read once at import and
   * converted into this semantic relation, which layout can honour without ever
   * seeing a pixel. A note that covers nothing is not anchored to anything.
   */
  readonly covers?: readonly NodeId[];
  /**
   * For a `subgraph` only: the graph it contains. Required on one, forbidden
   * on everything else.
   *
   * This kind existed with ZERO justifying instances until the host supplied
   * them. The owner's seven live workflows are 30 phases, and a phase is
   * exactly this shape: a nested graph plus two policies scoped to it (the
   * gate's retry budget, and `maxParallelBranches`). Nesting is what makes
   * those two scopable -- flattened, "retry this phase" has nowhere to attach.
   * n8n reaches the same shape from the other side: `executeWorkflowTrigger`
   * appears 8 times in the n8n corpus, so a nested graph beginning with its own
   * entry trigger is the established idiom rather than an invention here.
   */
  readonly graph?: Graph;
  readonly source?: SourceSpan;
  /** Free-form, never interpreted by the graph. Model name, prompt, note text. */
  readonly config?: Readonly<Record<string, unknown>>;
  /**
   * What each SCALAR config key means, for a reader and for the canvas form:
   * one `ConfigDescriptor` per described key. Never read by the executor. The
   * parser refuses a descriptor for a key `config` lacks, an unknown descriptor
   * field, a constraint that does not fit the value's type, and a current value
   * outside its own constraint (`graph-file.ts`).
   */
  readonly configSchema?: Readonly<Record<string, ConfigDescriptor>>;
}

/**
 * The descriptor vocabulary, AS DATA, for the same reason `NODE_KINDS` is: the
 * parser has to refuse an unknown field at runtime, and the JSON Schema and the
 * client's mirror are drift-tested against this list.
 */
export const CONFIG_DESCRIPTOR_FIELDS = [
  'label', 'description', 'unit', 'min', 'max', 'integer', 'choices', 'multiline',
] as const;

/**
 * How one setting is presented and bounded. The TYPE is never declared: it is
 * the type the value already has, which the canvas already refuses to change.
 */
export interface ConfigDescriptor {
  /** Display name. Absent means the key. */
  readonly label?: string;
  readonly description?: string;
  /** Shown beside the label, e.g. "days". */
  readonly unit?: string;
  /** Numbers only. */
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  /** Every entry has the value's own type. Rendered as a select. */
  readonly choices?: readonly (string | number)[];
  /** Strings only. Rendered as a textarea. */
  readonly multiline?: boolean;
}

export interface Edge {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly kind: EdgeKind;
  /** Output port index on `from`. 0 unless the source branches. */
  readonly port: number;
  /**
   * Input port index on `to`. 0 unless the target has several inputs -- a Merge
   * distinguishes its inputs, and losing this would silently reorder a fan-in.
   */
  readonly inputPort: number;
}

export interface Graph {
  readonly id: string;
  readonly label: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly Edge[];
}

/**
 * n8n's connection-kind names, mapped to ours. Present so a graph derived from
 * code can be compared edge-for-edge against an n8n export -- the only ground
 * truth available for whether this schema is sufficient.
 */
export const FROM_N8N_EDGE_KIND: Readonly<Record<string, EdgeKind>> = {
  main: 'main',
  ai_languageModel: 'model',
  ai_tool: 'tool',
  ai_memory: 'memory',
  ai_vectorStore: 'vectorStore',
  ai_embedding: 'embedding',
  ai_outputParser: 'outputParser',
};

export const ATTACHMENT_ROLES: readonly AttachmentRole[] = [
  'model',
  'tool',
  'memory',
  'vectorStore',
  'embedding',
  'outputParser',
];

/** Every legal `Edge.kind`, as data. Same reason as `NODE_KINDS`. */
export const EDGE_KINDS: readonly EdgeKind[] = ['main', 'error', ...ATTACHMENT_ROLES];

export function isAttachmentRole(kind: EdgeKind): kind is AttachmentRole {
  return kind !== 'main' && kind !== 'error';
}

/** Nodes that may legitimately emit `main` on a port above 0. */
const MULTI_OUTPUT_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(['branch', 'loop']);

/**
 * Structural problems, as a list. Empty means the graph is well formed.
 * This is validation, not linting -- see `findUnreachable` for the latter.
 */
export function validateGraph(graph: Graph): string[] {
  const problems: string[] = [];
  const byId = new Map<NodeId, GraphNode>();

  for (const node of graph.nodes) {
    if (byId.has(node.id)) problems.push(`duplicate node id "${node.id}"`);
    byId.set(node.id, node);
  }

  for (const node of graph.nodes) {
    // A nested graph is validated by the SAME rules, with its problems prefixed
    // so a failure names the phase it came from. Without the recursion a broken
    // phase would ride inside a graph that reports itself clean.
    if (node.kind === 'subgraph') {
      if (!node.graph) {
        problems.push(`subgraph "${node.id}" carries no nested graph`);
      } else {
        for (const p of validateGraph(node.graph)) problems.push(`in subgraph "${node.id}": ${p}`);
      }
    } else if (node.graph !== undefined) {
      problems.push(`"${node.id}" (${node.kind}) carries a nested graph, but only a subgraph may`);
    }

    if (node.retry !== undefined && !RETRY_KINDS.includes(node.kind)) {
      problems.push(`"${node.id}" (${node.kind}) declares retry, but only a ${RETRY_KINDS.join(' or ')} may`);
    }

    if (node.covers === undefined) continue;
    // `covers` is annotation, so only annotation may carry it. Allowing a step
    // to "cover" another node would be a second, silent edge kind.
    if (node.kind !== 'note') {
      problems.push(`"${node.id}" (${node.kind}) declares covers, but only a note may`);
      continue;
    }
    for (const id of node.covers) {
      const target = byId.get(id);
      if (!target) problems.push(`note "${node.id}" covers unknown node "${id}"`);
      else if (target.kind === 'note') problems.push(`note "${node.id}" covers note "${id}"`);
    }
  }

  for (const edge of graph.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from) problems.push(`edge from unknown node "${edge.from}"`);
    if (!to) problems.push(`edge to unknown node "${edge.to}"`);
    if (edge.port < 0) problems.push(`negative port on ${edge.from} -> ${edge.to}`);
    if (!from || !to) continue;

    if (edge.kind === 'main' && edge.port > 0 && !MULTI_OUTPUT_KINDS.has(from.kind)) {
      problems.push(
        `"${edge.from}" (${from.kind}) emits main on port ${edge.port}, but only branch/loop nodes have multiple data outputs`,
      );
    }
    if (edge.kind === 'error' && !from.canFail) {
      problems.push(`"${edge.from}" has an error edge but is not declared as able to fail`);
    }
    if (isAttachmentRole(edge.kind) && from.kind !== 'attachment') {
      problems.push(
        `"${edge.from}" (${from.kind}) supplies a "${edge.kind}" attachment; only attachment nodes may`,
      );
    }
    if (from.kind === 'note' || to.kind === 'note') {
      problems.push(`note "${from.kind === 'note' ? edge.from : edge.to}" may not have edges`);
    }
    if (to.kind === 'trigger' && edge.kind === 'main') {
      problems.push(`trigger "${edge.to}" has an inbound data edge`);
    }
  }

  return problems;
}

/**
 * Nodes not reachable from any trigger by following `main` and `error` edges.
 *
 * This is the check that catches the defect found in the owner's most-executed
 * workflow: a Google Drive node with no inbound edge, so five model calls
 * produced four documents and saved none. Notes and attachments are excluded --
 * an attachment is reached by its consumer, not by data flow.
 *
 * `error` EDGES COUNT, and leaving them out was a false positive with teeth.
 * This followed `main` only while it was test-only, where nothing in the corpus
 * had an error handler reached solely by one. The moment
 * `automation-module.js#loadAutomation` promoted it to a production refusal, the
 * first live run of `morning-readiness` was rejected for an unreachable
 * `agenda-unavailable` -- the handler on the automation's own error edge, which
 * runs whenever `agenda` throws. A failure handler is reached by the graph, just
 * not on the happy path, and `execute.ts#flowEdges` has always treated the two
 * kinds as one for exactly this reason. Including them still catches a node with
 * no inbound edge at all, which is the whole point.
 */
export function findUnreachable(graph: Graph): NodeId[] {
  const outgoing = new Map<NodeId, NodeId[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'main' && edge.kind !== 'error') continue;
    const list = outgoing.get(edge.from);
    if (list) list.push(edge.to);
    else outgoing.set(edge.from, [edge.to]);
  }

  const seen = new Set<NodeId>();
  const queue = graph.nodes.filter((n) => n.kind === 'trigger').map((n) => n.id);
  for (const id of queue) seen.add(id);

  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const next of outgoing.get(id) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }

  return graph.nodes
    .filter((n) => n.kind !== 'note' && n.kind !== 'attachment' && !seen.has(n.id))
    .map((n) => n.id);
}

/** Nodes with inbound `main` edges but no outbound ones. A terminal step is fine; a Merge is not. */
export function findDeadEnds(graph: Graph): NodeId[] {
  const hasOut = new Set(graph.edges.filter((e) => e.kind === 'main').map((e) => e.from));
  const hasIn = new Set(graph.edges.filter((e) => e.kind === 'main').map((e) => e.to));
  return graph.nodes.filter((n) => hasIn.has(n.id) && !hasOut.has(n.id)).map((n) => n.id);
}
