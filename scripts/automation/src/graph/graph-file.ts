/**
 * `graph.json` -- the FILE FORMAT for an automation's wiring.
 *
 * ---------------------------------------------------------------------------
 * WHY A SECOND FORM AT ALL
 * ---------------------------------------------------------------------------
 *
 * A `defineAutomation` module is one TypeScript file holding both the wiring and
 * the bodies, and the wiring is only recoverable by RUNNING `build(caps)`. That
 * is fine for a person with an editor and fatal for a canvas: to change which
 * model a node runs on, an editor of that file would have to parse TypeScript,
 * find the literal, splice it and write the file back -- a parser, source spans
 * and a verification twin, for what is a configuration change.
 *
 * So an automation may instead be a DIRECTORY:
 *
 *     AUTOMATIONS/<name>/graph.json   wiring, config and `uses`. THE CANVAS WRITES THIS.
 *     AUTOMATIONS/<name>/bodies.ts    real TypeScript. THE AUTHOR WRITES THIS. Never rewritten.
 *
 * Both forms compile to the same `Graph` and both are executed by the same
 * `execute(workflow, bodies, ...)`, which has always taken the graph and the
 * bodies as two arguments. No new engine concept is introduced.
 *
 * ---------------------------------------------------------------------------
 * THE DOCUMENT IS A `Graph` PLUS `uses`, NOT A WRAPPER AROUND ONE
 * ---------------------------------------------------------------------------
 *
 * The obvious shape is `{id, label, uses, graph: {id, label, nodes, edges}}`,
 * and it stores the id and the label TWICE -- which is how the two copies start
 * disagreeing, and which a canvas editing one of them would make happen on the
 * first rename. A nested `subgraph` still carries a full `Graph` under
 * `nodes[].graph`, because there the nested id and label are genuinely its own.
 *
 * ---------------------------------------------------------------------------
 * THIS IS A TRUST BOUNDARY
 * ---------------------------------------------------------------------------
 *
 * The file is hand-written (or canvas-written) in the DATA root and reaches the
 * host through `JSON.parse`. Nothing has typechecked it, so every field is
 * checked here and the failure names the field. `validateGraph` then applies the
 * same structural rules a code-authored graph gets.
 */

import { malformedAction } from './define.ts';
import {
  ATTACHMENT_ROLES,
  CONFIG_DESCRIPTOR_FIELDS,
  EDGE_KINDS,
  NODE_KINDS,
  RETRY_MAX_LIMIT,
  RETRY_WAIT_MS_LIMIT,
  validateGraph,
  type ConfigDescriptor,
  type Edge,
  type EdgeKind,
  type Graph,
  type GraphNode,
  type NodeId,
  type NodeKind,
} from './schema.ts';

/** The JSON Schema a `graph.json` may point `$schema` at. Generated beside it by the loader. */
export const GRAPH_SCHEMA_FILE = 'automation-graph.schema.json';

/** What a parsed, validated `graph.json` yields. */
export interface GraphFile {
  readonly id: string;
  readonly label: string;
  readonly uses: readonly string[];
  readonly graph: Graph;
}

/** A node `type` name. Mirrored by the JSON Schema's `type.pattern` (drift-tested). */
const TYPE_NAME_RE = /^[a-z][a-z0-9-]*$/;
/** The only kinds whose behaviour a `type` names. */
const TYPED_KINDS: readonly NodeKind[] = ['step', 'branch', 'loop'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Parse and validate a `graph.json` document.
 *
 * @param doc the result of `JSON.parse` -- reading the file is the host's job
 * @param where a path or name, used only in the error message
 * @throws naming every problem at once, because fixing one field at a time
 *   through five separate runs is how a format gets a reputation
 */
export function parseGraphFile(doc: unknown, where: string): GraphFile {
  const problems: string[] = [];
  if (!isRecord(doc)) {
    throw new Error(`${where} is not a JSON object. Expected {id, label, uses, nodes, edges}.`);
  }

  const id = typeof doc['id'] === 'string' ? doc['id'] : '';
  if (id.length === 0) problems.push('"id" must be a non-empty string');

  const label = typeof doc['label'] === 'string' ? doc['label'] : '';
  if (label.length === 0) problems.push('"label" must be a non-empty string');

  // FAIL-CLOSED, exactly as `defineAutomation`'s is: an absent `uses` permits
  // nothing. An automation that reaches Google must say so in either form, and
  // the RULE lives once -- `malformedAction` is shared, so a typo is refused with
  // the same words here as it is in a module.
  const uses: string[] = [];
  const rawUses = doc['uses'];
  if (rawUses !== undefined) {
    if (!Array.isArray(rawUses)) {
      problems.push('"uses" must be an array of action names, e.g. ["google:calendar-list", "notify"]');
    } else {
      for (const action of rawUses) {
        if (typeof action !== 'string' || action.length === 0) {
          problems.push('"uses" holds a non-string entry');
          continue;
        }
        const problem = malformedAction(action);
        if (problem !== null) problems.push(`"uses": ${problem}`);
        else uses.push(action);
      }
    }
  }

  const nodes = parseNodes(doc['nodes'], problems, 'nodes');
  const edges = parseEdges(doc['edges'], problems);

  if (problems.length > 0) {
    throw new Error(`${where} is not a well-formed automation graph:\n  ${problems.join('\n  ')}`);
  }

  const graph: Graph = { id, label, nodes, edges };
  // The SAME structural rules a code-authored graph gets. Running them here means
  // a canvas write and a `workflow(...)` call are held to one standard.
  const structural = validateGraph(graph);
  if (structural.length > 0) {
    throw new Error(`${where} is not a well-formed automation graph:\n  ${structural.join('\n  ')}`);
  }

  return { id, label, uses, graph };
}

function parseNodes(raw: unknown, problems: string[], path: string): GraphNode[] {
  if (!Array.isArray(raw)) {
    problems.push(`"${path}" must be an array`);
    return [];
  }
  const nodes: GraphNode[] = [];
  raw.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} is not an object`);
      return;
    }
    const nodeId = typeof entry['id'] === 'string' ? entry['id'] : '';
    if (nodeId.length === 0) problems.push(`${at}.id must be a non-empty string`);

    const kind = entry['kind'];
    if (!(NODE_KINDS as readonly unknown[]).includes(kind)) {
      problems.push(`${at}.kind is "${String(kind)}"; expected one of ${NODE_KINDS.join(', ')}`);
      return;
    }

    const node: Record<string, unknown> = { id: nodeId, kind: kind as NodeKind };
    if (entry['type'] !== undefined) {
      const type = entry['type'];
      if (typeof type !== 'string') problems.push(`${at}.type must be a string`);
      else if (!TYPE_NAME_RE.test(type)) {
        problems.push(`${at}.type "${type}" of node "${nodeId}" must match ${TYPE_NAME_RE.source}`);
      } else if (!TYPED_KINDS.includes(kind as NodeKind)) {
        problems.push(`${at}.type of node "${nodeId}" is not allowed on a ${String(kind)}; only ${TYPED_KINDS.join(', ')} have a behaviour to name`);
      } else node['type'] = type;
    }
    // The label DEFAULTS TO THE ID, which is what `buildGraph` does for a
    // code-authored node. A canvas that has not been given a display name must
    // produce the same graph a `step('probe')` does, or the two forms diverge on
    // the first node anybody draws.
    node['label'] = typeof entry['label'] === 'string' && entry['label'].length > 0
      ? entry['label'] : nodeId;

    if (entry['outputs'] !== undefined) {
      if (!Array.isArray(entry['outputs']) || entry['outputs'].some((o) => typeof o !== 'string')) {
        problems.push(`${at}.outputs must be an array of strings`);
      } else node['outputs'] = entry['outputs'];
    }
    if (entry['canFail'] !== undefined) {
      if (typeof entry['canFail'] !== 'boolean') problems.push(`${at}.canFail must be a boolean`);
      else node['canFail'] = entry['canFail'];
    }
    if (entry['retry'] !== undefined) {
      const retry = entry['retry'];
      const extra = isRecord(retry) ? Object.keys(retry).filter((k) => k !== 'max' && k !== 'waitMs') : [];
      if (!isRecord(retry)) {
        problems.push(`${at}.retry must be an object { max, waitMs }`);
      } else if (extra.length > 0) {
        problems.push(`${at}.retry has unknown field(s) ${extra.join(', ')}; it takes only max and waitMs`);
      } else if (!Number.isInteger(retry['max']) || (retry['max'] as number) < 1 || (retry['max'] as number) > RETRY_MAX_LIMIT) {
        problems.push(`${at}.retry.max must be an integer from 1 to ${RETRY_MAX_LIMIT} (extra attempts after the first)`);
      } else if (!Number.isInteger(retry['waitMs']) || (retry['waitMs'] as number) < 0 || (retry['waitMs'] as number) > RETRY_WAIT_MS_LIMIT) {
        problems.push(`${at}.retry.waitMs must be an integer from 0 to ${RETRY_WAIT_MS_LIMIT}`);
      } else node['retry'] = { max: retry['max'], waitMs: retry['waitMs'] };
    }
    if (entry['credential'] !== undefined) {
      if (typeof entry['credential'] !== 'string') problems.push(`${at}.credential must be a string`);
      else node['credential'] = entry['credential'];
    }
    if (entry['covers'] !== undefined) {
      if (!Array.isArray(entry['covers']) || entry['covers'].some((c) => typeof c !== 'string')) {
        problems.push(`${at}.covers must be an array of node ids`);
      } else node['covers'] = entry['covers'];
    }
    if (entry['config'] !== undefined) {
      if (!isRecord(entry['config'])) problems.push(`${at}.config must be an object`);
      else node['config'] = entry['config'];
    }
    if (entry['configSchema'] !== undefined) {
      const described = parseConfigSchema(
        entry['configSchema'], isRecord(entry['config']) ? entry['config'] : {}, problems, at,
      );
      if (described !== null) node['configSchema'] = described;
    }
    if (entry['graph'] !== undefined) {
      // A nested graph is parsed by the SAME function, so a phase inside an
      // automation is held to every rule the top level is. Its problems carry the
      // nesting path, which is the only way an error message can say WHICH phase.
      const nested = entry['graph'];
      if (!isRecord(nested)) {
        problems.push(`${at}.graph must be an object`);
      } else {
        const nestedId = typeof nested['id'] === 'string' ? nested['id'] : '';
        const nestedLabel = typeof nested['label'] === 'string' ? nested['label'] : '';
        if (nestedId.length === 0) problems.push(`${at}.graph.id must be a non-empty string`);
        node['graph'] = {
          id: nestedId,
          label: nestedLabel.length > 0 ? nestedLabel : nestedId,
          nodes: parseNodes(nested['nodes'], problems, `${at}.graph.nodes`),
          edges: parseEdges(nested['edges'], problems, `${at}.graph.edges`),
        } satisfies Graph;
      }
    }

    nodes.push(node as unknown as GraphNode);
  });
  return nodes;
}

/**
 * A node's `configSchema`, validated against the node's own `config`.
 *
 * STRICT ON PURPOSE, because the file is hand-edited: a descriptor for a key the
 * config lacks (a typo) or an unknown descriptor field (`desciption`) would
 * otherwise be ignored -- a description that silently describes nothing. And a
 * CURRENT value outside its own declared constraint is refused here, at load,
 * because the alternative is a run that proceeds with a value its author said
 * was impossible. `null` means "not set" and always passes.
 *
 * The descriptor is kept EXACTLY as written (no defaults materialised), so an
 * unmodified save stays a no-op diff.
 */
function parseConfigSchema(
  raw: unknown,
  config: Record<string, unknown>,
  problems: string[],
  at: string,
): Record<string, ConfigDescriptor> | null {
  if (!isRecord(raw)) {
    problems.push(`${at}.configSchema must be an object`);
    return null;
  }
  const out: Record<string, ConfigDescriptor> = {};
  for (const [key, d] of Object.entries(raw)) {
    const p = `${at}.configSchema.${key}`;
    if (!isRecord(d)) {
      problems.push(`${p} must be an object`);
      continue;
    }
    if (!(key in config)) {
      problems.push(`${p} describes a setting config does not have`);
      continue;
    }
    const value = config[key];
    if (value !== null && typeof value === 'object') {
      problems.push(`${p} describes a nested value; only a scalar setting can be described`);
      continue;
    }

    const before = problems.length;
    for (const field of Object.keys(d)) {
      if (!(CONFIG_DESCRIPTOR_FIELDS as readonly string[]).includes(field)) {
        problems.push(`${p}.${field} is not a descriptor field (expected one of ${CONFIG_DESCRIPTOR_FIELDS.join(', ')})`);
      }
    }
    for (const f of ['label', 'description', 'unit'] as const) {
      if (d[f] !== undefined && typeof d[f] !== 'string') problems.push(`${p}.${f} must be a string`);
    }
    for (const f of ['min', 'max'] as const) {
      if (d[f] !== undefined && (typeof d[f] !== 'number' || !Number.isFinite(d[f]))) {
        problems.push(`${p}.${f} must be a finite number`);
      }
    }
    for (const f of ['integer', 'multiline'] as const) {
      if (d[f] !== undefined && typeof d[f] !== 'boolean') problems.push(`${p}.${f} must be a boolean`);
    }
    const choices = d['choices'];
    if (choices !== undefined && (!Array.isArray(choices) || choices.length === 0)) {
      problems.push(`${p}.choices must be a non-empty array`);
    }

    // THE CONSTRAINT MUST FIT THE VALUE'S TYPE. Null carries no type to fit.
    const type = value === null ? null : typeof value;
    if (type !== null) {
      for (const f of ['min', 'max', 'integer'] as const) {
        if (d[f] !== undefined && type !== 'number') {
          problems.push(`${p}.${f} applies to a number, and config.${key} is a ${type}`);
        }
      }
      if (d['multiline'] !== undefined && type !== 'string') {
        problems.push(`${p}.multiline applies to a string, and config.${key} is a ${type}`);
      }
      if (Array.isArray(choices) && choices.length > 0) {
        if (type === 'boolean') problems.push(`${p}.choices cannot describe a boolean, which is already a checkbox`);
        else if (choices.some((c) => typeof c !== type)) problems.push(`${p}.choices must all be ${type}s, like config.${key}`);
      }
    } else if (Array.isArray(choices) && new Set(choices.map((c) => typeof c)).size > 1) {
      problems.push(`${p}.choices must all be of one type`);
    }
    if (typeof d['min'] === 'number' && typeof d['max'] === 'number' && d['min'] > d['max']) {
      problems.push(`${p} has min ${d['min']} above max ${d['max']}`);
    }
    if (problems.length > before) continue;

    // THE CURRENT VALUE MUST SATISFY WHAT ITS AUTHOR DECLARED.
    if (typeof value === 'number') {
      if (typeof d['min'] === 'number' && value < d['min']) problems.push(`${at}.config.${key} is ${value}, below its min of ${d['min']}`);
      if (typeof d['max'] === 'number' && value > d['max']) problems.push(`${at}.config.${key} is ${value}, above its max of ${d['max']}`);
      if (d['integer'] === true && !Number.isInteger(value)) problems.push(`${at}.config.${key} is ${value}, which is not a whole number`);
    }
    if (value !== null && Array.isArray(choices) && !choices.includes(value as string | number)) {
      problems.push(`${at}.config.${key} is ${JSON.stringify(value)}, which is not one of its choices (${choices.map((c) => JSON.stringify(c)).join(', ')})`);
    }
    out[key] = d as ConfigDescriptor;
  }
  return out;
}

/* ===========================================================================
 * THE WRITER
 *
 * `bodies.ts` and `graph.json` are files a HUMAN owns and edits in a real
 * editor. A canvas that reformats the whole document on every save -- expanding
 * every terse line into a verbose one -- is hostile to the person whose file it
 * is, and it buries the one line that actually changed in a 200-line diff.
 *
 * THE BINDING RULE IS THEREFORE: AN UNMODIFIED SAVE IS A NO-OP DIFF. The
 * acceptance test is a byte comparison of the shipped `credential-canary`
 * template after a read-then-write round trip
 * (`test/graph-file.test.ts`).
 *
 * A naive `JSON.stringify(parsed, null, 2)` breaks that four ways:
 *
 *   1. `$schema` is on disk and absent from `GraphFile`, and dropping it kills
 *      editor completion and inline validation for that file.
 *   2. On disk `nodes`/`edges` are siblings of `id`/`label`/`uses`; parsed they
 *      sit inside `graph`, with the id and the label duplicated.
 *   3. PARSING MATERIALISES DEFAULTS -- a node's `label` from its id, an edge's
 *      `kind` to `main`, `port`/`inputPort` to 0. The shipped template writes
 *      none of them, so echoing them back rewrites every line.
 *   4. One node per line is how a person reads a graph. `JSON.stringify` with
 *      an indent puts every field on its own line, turning 7 nodes into 30.
 *
 * So the writer omits every default it can PROVE is a default, and writes a
 * node or an edge on one line unless it carries nested data.
 * ======================================================================== */

/** Document-level fields that live on disk and are not part of `GraphFile`. */
export interface SerialiseOptions {
  /**
   * The `$schema` value, carried forward VERBATIM from the existing file and
   * omitted when there is none. It is a path relative to the data root that the
   * scaffold controls -- a value invented here could point an author's editor at
   * a file that does not exist.
   */
  readonly schema?: string | undefined;
}

/**
 * Render a `graph.json` document. The inverse of `parseGraphFile`, and it lives
 * beside it so the format has ONE definition site.
 *
 * @returns the file's full text, newline-terminated
 */
export function serialiseGraphFile(file: GraphFile, options: SerialiseOptions = {}): string {
  const byId = new Map<NodeId, GraphNode>(file.graph.nodes.map((n) => [n.id, n]));
  const entries: string[] = [];
  if (options.schema !== undefined) entries.push(`  "$schema": ${JSON.stringify(options.schema)}`);
  entries.push(`  "id": ${JSON.stringify(file.id)}`);
  entries.push(`  "label": ${JSON.stringify(file.label)}`);
  // ALWAYS EMITTED, even as `[]`. Absent and `[]` mean the same thing to the
  // parser and NOT to a human: `[]` is the explicit fail-closed statement that
  // this automation performs no outward action, and a silence is not.
  entries.push(`  "uses": ${inlineValue([...file.uses])}`);
  entries.push(`  "nodes": ${blockArray(file.graph.nodes.map((n) => render(nodeRecord(n), '    ')))}`);
  entries.push(`  "edges": ${blockArray(file.graph.edges.map((e) => render(edgeRecord(e, byId), '    ')))}`);
  return `{\n${entries.join(',\n')}\n}\n`;
}

/** A node, with every provable default dropped. Key order is fixed. */
function nodeRecord(node: GraphNode): Record<string, unknown> {
  const out: Record<string, unknown> = { id: node.id, kind: node.kind };
  if (node.type !== undefined) out['type'] = node.type;
  // The label DEFAULTS TO THE ID on the way in, so writing it back when it
  // equals the id adds a field to every node the author left terse.
  if (node.label !== node.id) out['label'] = node.label;
  if (node.outputs !== undefined) out['outputs'] = [...node.outputs];
  if (node.canFail !== undefined) out['canFail'] = node.canFail;
  if (node.retry !== undefined) out['retry'] = { max: node.retry.max, waitMs: node.retry.waitMs };
  if (node.credential !== undefined) out['credential'] = node.credential;
  if (node.covers !== undefined) out['covers'] = [...node.covers];
  if (node.config !== undefined) out['config'] = node.config;
  if (node.configSchema !== undefined) out['configSchema'] = node.configSchema;
  if (node.graph !== undefined) out['graph'] = graphRecord(node.graph);
  return out;
}

/** A nested `subgraph`'s own graph. Its id and label are genuinely its own. */
function graphRecord(graph: Graph): Record<string, unknown> {
  const out: Record<string, unknown> = { id: graph.id };
  if (graph.label !== graph.id) out['label'] = graph.label;
  out['nodes'] = graph.nodes.map(nodeRecord);
  out['edges'] = graph.edges.map((e) => edgeRecord(e, new Map(graph.nodes.map((n) => [n.id, n]))));
  return out;
}

function edgeRecord(edge: Edge, byId: ReadonlyMap<NodeId, GraphNode>): Record<string, unknown> {
  const out: Record<string, unknown> = { from: edge.from, to: edge.to };
  if (edge.kind !== 'main') out['kind'] = edge.kind;
  // A ZERO PORT IS ONLY A DEFAULT WHEN THE SOURCE HAS ONE OUTPUT. On a `branch`
  // or a `loop`, port 0 NAMES the first declared output, so it is a decision the
  // author made and dropping it leaves `{from, to}` sitting beside a sibling
  // that says `"port": 1` -- the reader can no longer see which output was
  // taken. This is why the shipped template's explicit `"port": 0` survives a
  // round trip. `inputPort` gets no symmetric rule: a fan-in target does not
  // declare named inputs, so its 0 carries nothing.
  if (edge.port !== 0 || hasSeveralOutputs(byId.get(edge.from))) out['port'] = edge.port;
  if (edge.inputPort !== 0) out['inputPort'] = edge.inputPort;
  return out;
}

function hasSeveralOutputs(node: GraphNode | undefined): boolean {
  return node !== undefined && (node.kind === 'branch' || node.kind === 'loop');
}

/** `[\n    <item>,\n    <item>\n  ]`, or `[]` when there is nothing in it. */
function blockArray(items: readonly string[]): string {
  if (items.length === 0) return '[]';
  return `[\n    ${items.join(',\n    ')}\n  ]`;
}

/**
 * One record. Terse (`{ "id": "wake", "kind": "trigger" }`) unless it carries
 * nested data -- an agent step's `config.agent` holds a prompt, and a prompt on
 * one line is unreadable.
 */
function render(record: Record<string, unknown>, indent: string): string {
  const entries = Object.entries(record);
  if (entries.every(([, value]) => isInlineable(value))) {
    return `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inlineValue(v)}`).join(', ')} }`;
  }
  return JSON.stringify(record, null, 2).split('\n').join(`\n${indent}`);
}

/** A scalar, or an array of scalars short enough to belong on its line. */
function isInlineable(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((entry) => entry === null || typeof entry !== 'object');
  return value === null || typeof value !== 'object';
}

function inlineValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => JSON.stringify(entry)).join(', ')}]`;
  return JSON.stringify(value);
}

function parseEdges(raw: unknown, problems: string[], path = 'edges'): Edge[] {
  if (!Array.isArray(raw)) {
    problems.push(`"${path}" must be an array`);
    return [];
  }
  const edges: Edge[] = [];
  raw.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} is not an object`);
      return;
    }
    const from = typeof entry['from'] === 'string' ? entry['from'] : '';
    const to = typeof entry['to'] === 'string' ? entry['to'] : '';
    if (from.length === 0) problems.push(`${at}.from must be a node id`);
    if (to.length === 0) problems.push(`${at}.to must be a node id`);

    // ABSENT MEANS 'main'. Every edge anyone draws by hand is a data edge, and an
    // `error` or an attachment edge is always deliberate -- so the default is the
    // one that cannot be chosen by accident.
    const kind = entry['kind'] === undefined ? 'main' : entry['kind'];
    if (!(EDGE_KINDS as readonly unknown[]).includes(kind)) {
      problems.push(
        `${at}.kind is "${String(kind)}"; expected one of ${EDGE_KINDS.join(', ')} ` +
        `(the attachment roles are ${ATTACHMENT_ROLES.join(', ')})`,
      );
      return;
    }

    const port = entry['port'] === undefined ? 0 : entry['port'];
    const inputPort = entry['inputPort'] === undefined ? 0 : entry['inputPort'];
    if (!Number.isInteger(port)) problems.push(`${at}.port must be an integer`);
    if (!Number.isInteger(inputPort)) problems.push(`${at}.inputPort must be an integer`);

    edges.push({
      from,
      to,
      kind: kind as EdgeKind,
      port: Number.isInteger(port) ? port as number : 0,
      inputPort: Number.isInteger(inputPort) ? inputPort as number : 0,
    });
  });
  return edges;
}
