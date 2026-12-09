/**
 * Imports an n8n workflow export into the schema.
 *
 * This exists to test the schema, not to build an n8n importer. If all 17 real
 * workflows survive this round trip with no unknown kinds and no validation
 * errors, the schema is sufficient for the corpus. If one does not, the schema
 * is wrong and we learn exactly where.
 *
 * n8n's `connections` object is keyed by node NAME, so names are used as ids.
 */

import {
  FROM_N8N_EDGE_KIND,
  type Edge,
  type Graph,
  type GraphNode,
  type NodeKind,
} from './schema.ts';

export interface N8nExport {
  id?: string;
  name?: string;
  nodes?: N8nNode[];
  connections?: Record<string, Record<string, ({ node: string; index?: number }[] | null)[]>>;
}

interface N8nNode {
  name: string;
  type: string;
  onError?: string;
  /** Canvas top-left, in n8n's own coordinates. Read once, never imported. */
  position?: [number, number];
  parameters?: Record<string, unknown>;
  /** Keyed by credential TYPE, e.g. `{ googleDriveOAuth2Api: { id, name } }`. */
  credentials?: Record<string, { id?: string; name?: string }>;
}

/** A node with this setting gains a second output carrying its failure. */
const ERROR_OUTPUT = 'continueErrorOutput';

/**
 * Sticky size when the export omits it. Zero of the corpus's 55 notes do, so
 * this is defensive only; the numbers are n8n's own defaults for a new sticky,
 * which is the least surprising thing to assume about a note it did not size.
 */
const DEFAULT_NOTE_W = 240;
const DEFAULT_NOTE_H = 160;

/** Unknown connection kinds are an error, never silently dropped. */
export function importN8n(source: N8nExport): Graph {
  const canFail = new Set(
    (source.nodes ?? []).filter((n) => n.onError === ERROR_OUTPUT).map((n) => n.name),
  );

  // A node that supplies an ai_* connection IS an attachment, whatever it is
  // called. Deriving this from the edges beats guessing from the type name:
  // n8n uses both `toolWorkflow` and `gmailTool`, and any ordinary node has a
  // `*Tool` variant, so a name heuristic alone is wrong by construction.
  const attachmentSources = new Set<string>();
  for (const [from, outputs] of Object.entries(source.connections ?? {})) {
    for (const n8nKind of Object.keys(outputs)) {
      if (n8nKind !== 'main') attachmentSources.add(from);
    }
  }

  const kindOf = (n: N8nNode): NodeKind =>
    attachmentSources.has(n.name) ? 'attachment' : classify(n.type);

  const covers = coveredNodes(source.nodes ?? [], kindOf);

  const nodes: GraphNode[] = (source.nodes ?? []).map((n) => ({
    id: n.name,
    kind: kindOf(n),
    label: n.name,
    canFail: canFail.has(n.name),
    credential: credentialOf(n),
    covers: covers.get(n.name),
    config: { n8nType: n.type, ...(n.parameters ?? {}) },
  }));

  const edges: Edge[] = [];
  for (const [from, outputs] of Object.entries(source.connections ?? {})) {
    for (const [n8nKind, branches] of Object.entries(outputs)) {
      const kind = FROM_N8N_EDGE_KIND[n8nKind];
      if (!kind) {
        throw new Error(`unmapped n8n connection kind "${n8nKind}" from node "${from}"`);
      }
      branches.forEach((targets, port) => {
        // main[1] means the false branch on an If, but the ERROR output on any
        // node configured with onError. Only the source node's setting tells
        // them apart, so the distinction has to be made here, not downstream.
        const resolved = kind === 'main' && port > 0 && canFail.has(from) ? 'error' : kind;
        for (const target of targets ?? []) {
          edges.push({ from, to: target.node, kind: resolved, port, inputPort: target.index ?? 0 });
        }
      });
    }
  }

  return { id: source.id ?? 'unknown', label: source.name ?? 'unnamed', nodes, edges };
}

/**
 * Which nodes each sticky note sits on top of, in n8n canvas coordinates.
 *
 * This is the ONLY place geometry is read, and nothing leaves here but node
 * names. A node counts as covered when its own anchor point -- n8n draws a node
 * from its top-left, same as a sticky -- falls inside the note's rectangle.
 * Measured over the corpus that gives 36 anchored notes of 55 and 75 pairs;
 * using the node's centre instead moves those to 35 and 74, so the extra
 * assumption about node size buys nothing and is not made.
 *
 * The 19 notes that anchor to nothing are n8n's caption stickies, drawn in the
 * gap ABOVE the nodes they describe. They are genuinely unanchored, not missed.
 */
function coveredNodes(
  nodes: readonly N8nNode[],
  kindOf: (n: N8nNode) => NodeKind,
): Map<string, string[]> {
  const targets = nodes.filter((n) => kindOf(n) !== 'note' && n.position);
  const covers = new Map<string, string[]>();

  for (const note of nodes) {
    if (kindOf(note) !== 'note' || !note.position) continue;
    const [x, y] = note.position;
    const params = note.parameters ?? {};
    const w = typeof params.width === 'number' ? params.width : DEFAULT_NOTE_W;
    const h = typeof params.height === 'number' ? params.height : DEFAULT_NOTE_H;

    const inside = targets
      .filter((t) => {
        const [tx, ty] = t.position!;
        return tx >= x && tx <= x + w && ty >= y && ty <= y + h;
      })
      .map((t) => t.name);

    if (inside.length > 0) covers.set(note.name, inside);
  }

  return covers;
}

/**
 * n8n node type -> our node kind. The suffix after the last '.' is the type name.
 * Anything unrecognised is a `step`, which is the honest default: an opaque unit
 * of work with one input and one output.
 */
function classify(type: string): NodeKind {
  const short = type.split('.').pop() ?? type;

  if (short === 'stickyNote') return 'note';
  if (short === 'wait') return 'wait';
  if (short === 'merge') return 'merge';
  if (short === 'if' || short === 'switch' || short === 'filter') return 'branch';
  if (short === 'splitInBatches') return 'loop';
  if (short === 'executeWorkflow') return 'subgraph';
  if (/Trigger$/.test(short) || short === 'webhook') return 'trigger';
  if (isAttachment(short)) return 'attachment';
  return 'step';
}

/**
 * `credentials` is keyed by type and a node may declare several. The graph keeps
 * the credential's NAME, not its id or secret -- an id is instance-local and a
 * secret must never enter a graph that gets rendered, committed or handed to an
 * agent.
 */
function credentialOf(node: N8nNode): string | undefined {
  const entries = Object.entries(node.credentials ?? {});
  if (entries.length === 0) return undefined;
  return entries
    .map(([type, value]) => value?.name ?? type)
    .sort()
    .join(', ');
}

/**
 * Name-based fallback, used only for an attachment that is wired to nothing --
 * an orphaned model node has no ai_* edge to be recognised by. Both n8n naming
 * conventions are covered: `toolWorkflow` and `gmailTool`.
 */
function isAttachment(short: string): boolean {
  return (
    short.startsWith('lmChat') ||
    short.startsWith('lmOpen') ||
    short.startsWith('embeddings') ||
    short.startsWith('memory') ||
    short.startsWith('vectorStore') ||
    short.startsWith('outputParser') ||
    short.startsWith('tool') ||
    short.endsWith('Tool')
  );
}
