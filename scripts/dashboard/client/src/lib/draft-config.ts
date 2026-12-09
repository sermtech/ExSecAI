/**
 * ONE DRAFT, ONE SAVE: every node-settings edit as a pure transformation of the
 * page's single graph draft.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 *
 * The inspector and the node view used to keep a per-node settings draft with a
 * Save of its own that wrote the whole document, while the toolbar Save wrote the
 * canvas's topology draft. Selecting another node silently dropped the node edit,
 * and a toolbar Save left node edits pending. Two drafts over one file cannot be
 * kept honest, so there is one: `GraphDraft`.
 *
 * ---------------------------------------------------------------------------
 * THE SHAPE
 * ---------------------------------------------------------------------------
 *
 * `GraphDraft.graph` is the TOPOLOGY (nodes and edges as the canvas edits them,
 * `graph-edit.ts`). `GraphDraft.patches` are the fields the owner has TOUCHED, per
 * node, held the way the editor shows them: a number box is the string being
 * typed, not yet a number. `materialize` applies the patches over the topology and
 * returns the graph that is drawn and saved, plus every refusal.
 *
 * WHY PATCHES AND NOT A GRAPH: a half-typed value ("12." in a number box, a
 * required setting emptied, JSON that does not parse yet) has no representation
 * in a valid graph. The editor's form is therefore the source of truth for a
 * touched field and the graph is derived from it -- the same direction
 * `writeFor` used to run at save time, moved to every render.
 *
 * WHY ONLY TOUCHED FIELDS: a whole-form snapshot pins every other field to the
 * value it had when editing began, so a push that changes an untouched field
 * would read as the owner's own edit. `commitDraft` also drops a field that is
 * back at the value the graph has, so typing a character and deleting it leaves
 * the draft clean -- and "12." (different from "12") stays, so it can be typed.
 *
 * INVARIANT: a non-null `GraphDraft` is dirty (topology differs from the server's,
 * or a field is touched). `commitDraft` returns null otherwise, which is what
 * keeps `baseMtimeMs` honest: it is recorded at the FIRST edit and dropped with
 * the last one.
 *
 * Everything the old `FlowInspector` computed at save time (`draftOf`, `writeFor`,
 * `coerceConfig`) lives here; reading and writing the layout of an agent step's
 * harness/model/tier differently would produce a graph that renders correctly and
 * runs wrong.
 */

import type { AutomationGraphWrite } from './api/automations';
import { DEFAULT_NOTE_COLOR, DEFAULT_NOTE_WIDTH } from './note-style';
import { modelAttachmentOf } from './flow-graph';
import { choiceItems, isTopologyDirty, setChoices, type ChoiceItem, type TopologyDraft } from './graph-edit';
import {
  configFromForm, formFromConfig, mergeTypedConfig, type FormProblems, type TypedForm,
} from './typed-settings';
import type {
  CatalogType, FlowConfigDescriptor, FlowDocument, FlowGraph, FlowNode, NodeCatalog,
} from './types';

// ---------------------------------------------------------------------------
// Plain configuration: VALUES, NEVER KEYS
// ---------------------------------------------------------------------------

/**
 * `bodies.ts` reads a node's settings as `ctx.config.<key>`, exactly as a body
 * id, a `ctx.inputs` key and an idempotency key are read by node id. So the
 * untyped editor offers the keys the file ALREADY HAS and cannot add, remove or
 * rename one: a renamed key passes every load-time check and fails at 04:00
 * reading `undefined`. It cannot change a value's TYPE either -- `maxMessages:
 * "20"` is a string a body will do arithmetic on.
 */
export type ConfigScalar = string | number | boolean | null;

export const isScalar = (v: unknown): v is ConfigScalar =>
  v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * A NOTE's settings. Unlike every other node they are not limited to the keys already on the
 * file: nothing reads a note's config at run time, so `color` and `width` may be ADDED (the
 * server exempts `kind: 'note'` from the key-set rule for the same reason). Absent means the
 * default -- the yellow, narrow, empty note -- so a default value is never written back.
 */
export const NOTE_DEFAULTS: Readonly<Record<string, string>> = { text: '', color: DEFAULT_NOTE_COLOR, width: DEFAULT_NOTE_WIDTH };

/** The keys the untyped editor owns: scalar leaves, never `agent` (it has its own). */
export const scalarConfigKeys = (node: FlowNode): string[] => {
  const cfg = node.config ?? {};
  const own = Object.keys(cfg).filter((k) => k !== 'agent' && isScalar(cfg[k]));
  if (node.kind !== 'note') return own;
  return [...own, ...Object.keys(NOTE_DEFAULTS).filter((k) => !own.includes(k))];
};

/** The keys it deliberately does not own: objects and arrays. */
export const nestedConfigKeys = (node: FlowNode): string[] => {
  const cfg = node.config ?? {};
  return Object.keys(cfg).filter((k) => k !== 'agent' && !isScalar(cfg[k]));
};

/** A setting's descriptor from the node's `configSchema`, or undefined. */
export const descriptorOf = (node: FlowNode, key: string): FlowConfigDescriptor | undefined => node.configSchema?.[key];

/**
 * The descriptor's constraint on a value, as the refusal sentence or null. The
 * engine's parser refuses the same values on the save path (a 422); this saves
 * the round trip and names the fix in the owner's terms.
 */
export function constraintProblem(key: string, value: ConfigScalar, d: FlowConfigDescriptor | undefined): string | null {
  if (!d || value === null) return null;
  if (typeof value === 'number') {
    if (d.integer && !Number.isInteger(value)) return `"${key}" must be a whole number; ${value} is not.`;
    const low = d.min !== undefined && value < d.min;
    const high = d.max !== undefined && value > d.max;
    if (low || high) {
      if (d.min !== undefined && d.max !== undefined) return `"${key}" must be between ${d.min} and ${d.max}; ${value} is not.`;
      return d.min !== undefined ? `"${key}" must be at least ${d.min}; ${value} is not.` : `"${key}" must be at most ${d.max}; ${value} is not.`;
    }
  }
  if (d.choices && typeof value !== 'boolean' && !d.choices.includes(value)) {
    return `"${key}" must be one of ${d.choices.map((c) => JSON.stringify(c)).join(', ')}; ${JSON.stringify(value)} is not.`;
  }
  return null;
}

/** A refusal the user caused and can fix, as opposed to one the server sent. */
class ConfigTypeError extends Error {}

/**
 * Back to the types the file already had, keyed off the value ON THE NODE. An
 * empty box means `null` only where the stored value was already null, and `""`
 * where it was already a string -- decided by what is on disk rather than by what
 * was typed, so the same keystrokes always mean the same thing. THROWS a
 * `ConfigTypeError` naming the key.
 */
function coerceConfig(node: FlowNode, draft: Record<string, string | boolean>): Record<string, ConfigScalar> {
  const cfg = node.config ?? {};
  const out: Record<string, ConfigScalar> = {};
  for (const k of scalarConfigKeys(node)) {
    const original = cfg[k];
    const typed = draft[k];
    // A note key that is absent stays absent while it holds its default.
    if (node.kind === 'note' && original === undefined && (typed ?? NOTE_DEFAULTS[k]) === NOTE_DEFAULTS[k]) continue;
    if (typeof original === 'boolean') {
      out[k] = Boolean(typed);
      continue;
    }
    const s = typeof typed === 'string' ? typed : String(typed);
    if (typeof original === 'number') {
      const n = Number(s);
      if (s.trim() === '' || !Number.isFinite(n)) {
        throw new ConfigTypeError(
          `"${k}" holds a number (${original}) and ${JSON.stringify(s)} is not one. ` +
          'The type is kept because a body reads this value and will compute with it.',
        );
      }
      out[k] = n;
      const problem = constraintProblem(k, n, descriptorOf(node, k));
      if (problem) throw new ConfigTypeError(problem);
      continue;
    }
    if (original === null) {
      out[k] = s.length > 0 ? s : null;
      continue;
    }
    out[k] = s;
    const problem = constraintProblem(k, s, descriptorOf(node, k));
    if (problem) throw new ConfigTypeError(problem);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The editor's form for one node
// ---------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export const agentConfigOf = (node: FlowNode): Record<string, unknown> | null => {
  const cfg = node.config?.['agent'];
  return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg as Record<string, unknown> : null;
};

/** A step that declares its agent on the graph rather than in `bodies.ts`. */
export const isAgentStep = (node: FlowNode) => node.kind === 'step' && agentConfigOf(node) !== null;

/** A typed node's catalog entry, or null when the node is untyped or no catalog is to hand. */
export const typeOfNode = (node: FlowNode, catalog: NodeCatalog | null | undefined): CatalogType | null =>
  node.type !== undefined && catalog ? catalog.types.find((t) => t.type === node.type) ?? null : null;

/** One node's settings as the editor holds them. */
export interface NodeForm {
  label: string;
  /**
   * The SCALAR leaves of `node.config`, minus `agent`, held as the editor shows
   * them: a string per text and number box, a boolean per checkbox. Coerced back
   * to the type the file already had by `coerceConfig`.
   */
  config: Record<string, string | boolean>;
  /** On the `model` ATTACHMENT, not on the step. */
  harness: string;
  /** Also on the attachment. Null means the harness's own default. */
  model: string | null;
  access: string;
  /** Empty means the task's own run directory. */
  cwd: string;
  prompt: string;
  /** A TYPED node's settings as the form holds them; null for any other node. */
  typed: TypedForm | null;
  /** A `choices`-mode node's outputs (a decide's choices); null for any other node. */
  outputs: ChoiceItem[] | null;
  /**
   * The "On failure" retry, held as typed: extra tries after the first ('0' = off, else 1..5)
   * and the pause between them in SECONDS (stored as ms). Off is a form value; on the graph it is
   * the ABSENCE of `retry`. Only a step or a branch has them (`retryOf`).
   */
  retryMax: string;
  retryWaitSec: string;
}

export const RETRY_MAX_TRIES = 5;
export const RETRY_MAX_WAIT_SEC = 60;

/** Only these kinds may carry `retry`; the engine's parser refuses it on any other. */
export const canRetry = (node: FlowNode) => node.kind === 'step' || node.kind === 'branch';

/**
 * The `retry` a form means for `node`: `undefined` = off, an object = on, or `problem` naming
 * what the owner typed. The engine's parser refuses the same values on the save path.
 */
function retryOf(form: NodeForm): { retry: FlowNode['retry']; problem: null } | { problem: string } {
  const max = Number(form.retryMax);
  if (form.retryMax.trim() === '' || !Number.isInteger(max) || max < 0 || max > RETRY_MAX_TRIES) {
    return { problem: `Retry must be off or 1 to ${RETRY_MAX_TRIES} extra tries; ${JSON.stringify(form.retryMax)} is not.` };
  }
  if (max === 0) return { retry: undefined, problem: null };
  const wait = Number(form.retryWaitSec);
  if (form.retryWaitSec.trim() === '' || !Number.isFinite(wait) || wait < 0 || wait > RETRY_MAX_WAIT_SEC) {
    return { problem: `Retry wait must be a number of seconds from 0 to ${RETRY_MAX_WAIT_SEC}; ${JSON.stringify(form.retryWaitSec)} is not.` };
  }
  return { retry: { max, waitMs: Math.round(wait * 1000) }, problem: null };
}

/** The form the graph itself implies for `node`. */
export function formOf(node: FlowNode, graph: FlowGraph, type: CatalogType | null): NodeForm {
  const cfg = agentConfigOf(node) ?? {};
  const attachment = (modelAttachmentOf(node.id, graph)?.config ?? {}) as Record<string, unknown>;
  const model = str(attachment['model']);
  const plain: Record<string, string | boolean> = {};
  const raw = node.config ?? {};
  for (const k of scalarConfigKeys(node)) {
    const v = raw[k];
    // A number is held as a STRING while it is being typed, or "12" could not
    // pass through "1" and "". It becomes a number again in `coerceConfig`.
    plain[k] = typeof v === 'boolean' ? v : v === null ? '' : v === undefined ? (NOTE_DEFAULTS[k] ?? '') : String(v);
  }
  return {
    label: node.label,
    config: plain,
    harness: str(attachment['harness']),
    model: model.length > 0 ? model : null,
    access: str(cfg['access']),
    cwd: str(cfg['cwd']),
    prompt: str(cfg['prompt']),
    typed: type ? formFromConfig(type, node.config) : null,
    outputs: type?.outputs.mode === 'choices' ? choiceItems(node.outputs ?? []) : null,
    retryMax: String(node.retry?.max ?? 0),
    retryWaitSec: String((node.retry?.waitMs ?? 0) / 1000),
  };
}

/** The fields the owner touched on one node. `config` merges key by key. */
export type NodePatch = Partial<Omit<NodeForm, 'config'>> & { config?: Record<string, string | boolean> };
export type NodePatches = Record<string, NodePatch>;

/** The form the editor shows: the graph's, with the touched fields over it. */
export function mergedForm(base: NodeForm, patch: NodePatch | undefined): NodeForm {
  if (!patch) return base;
  return { ...base, ...patch, config: { ...base.config, ...patch.config } } as NodeForm;
}

/** One more touch on one node: the new patches, unpruned (`commitDraft` prunes). */
export function patchNode(patches: NodePatches, nodeId: string, change: NodePatch): NodePatches {
  const cur = patches[nodeId] ?? {};
  return {
    ...patches,
    [nodeId]: { ...cur, ...change, ...(change.config ? { config: { ...cur.config, ...change.config } } : {}) },
  };
}

// ---------------------------------------------------------------------------
// Deep equality over plain JSON-shaped values
// ---------------------------------------------------------------------------

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  return keys.length === Object.keys(bo).length && keys.every((k) => Object.hasOwn(bo, k) && same(ao[k], bo[k]));
}

// ---------------------------------------------------------------------------
// The graph a draft means
// ---------------------------------------------------------------------------

/** Everything wrong with one node's touched fields, in the shapes the editor needs. */
export interface NodeProblems {
  /** Per setting key, for the marks beside a typed field. */
  typed: FormProblems;
  /** `setChoices`' reason (an edge would be re-pointed, a duplicate, fewer than two). */
  choices: string | null;
  /** An untyped scalar the type rules refuse. */
  config: string | null;
  /** An agent step with nowhere to write its harness and model. */
  agent: string | null;
  /** A retry tries or wait the engine would refuse. */
  retry: string | null;
  /** Every problem as one sentence each, for a list that names the node. */
  lines: string[];
}

export interface Materialized {
  graph: FlowGraph;
  /** Only nodes that HAVE a problem. */
  problems: Record<string, NodeProblems>;
}

/**
 * The graph the draft means, and what is wrong with it. Best effort by design:
 * a field that cannot be applied (a word in a number box) keeps the graph's
 * value here and is REPORTED in `problems`, which blocks the Save. The rest of
 * the node's fields still apply, so the canvas shows the label being typed.
 *
 * IT SPREADS RATHER THAN PICKS, at every level. A field absent from a pick list
 * is silently destroyed on the next save and nothing reports it -- the
 * `flowToWorkflow` trap. Every key the editor does not own (`canFail`, a node's
 * `credential`, `config.agent.timeoutMinutes`, anything added later) rides
 * through untouched.
 */
export function materialize(topology: FlowGraph, patches: NodePatches, catalog: NodeCatalog | null | undefined): Materialized {
  let graph = topology;
  const problems: Record<string, NodeProblems> = {};

  for (const [id, patch] of Object.entries(patches)) {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) continue;
    const type = typeOfNode(node, catalog);
    const form = mergedForm(formOf(node, topology, type), patch);
    const found: NodeProblems = { typed: {}, choices: null, config: null, agent: null, retry: null, lines: [] };
    let next: FlowNode = { ...node, label: form.label };
    let attachmentPatch: { id: string; harness: string; model: string | null } | null = null;

    if (type && catalog) {
      const built = configFromForm(type, form.typed ?? {}, catalog.conditionOps);
      found.typed = built.problems;
      for (const [key, messages] of Object.entries(built.problems)) {
        for (const m of messages) found.lines.push(`${type.settings[key]?.label ?? key}: ${m}`);
      }
      if (Object.keys(built.problems).length === 0) next = { ...next, config: mergeTypedConfig(type, node.config, built.config) };
      if (form.outputs !== null) {
        const changed = setChoices(graph, id, form.outputs);
        if (!changed.ok) {
          found.choices = changed.reason;
          found.lines.push(`Choices: ${changed.reason}`);
        } else {
          const outputs = changed.graph.nodes.find((n) => n.id === id)?.outputs;
          if (outputs) next = { ...next, outputs };
        }
      }
    } else {
      try {
        next = { ...next, config: { ...node.config, ...coerceConfig(node, form.config) } };
      } catch (err) {
        if (!(err instanceof ConfigTypeError)) throw err;
        found.config = err.message;
        found.lines.push(err.message);
      }
      if (isAgentStep(node)) {
        const attachment = modelAttachmentOf(id, graph);
        if (!attachment) {
          found.agent =
            `agent step "${id}" has no model attachment, so there is nowhere to write the harness ` +
            'and model. It comes from a "model" node joined by a model edge.';
          found.lines.push(found.agent);
        } else {
          attachmentPatch = { id: attachment.id, harness: form.harness, model: form.model };
        }
        next = {
          ...next,
          config: { ...next.config, agent: { ...agentConfigOf(node), access: form.access, cwd: form.cwd.length > 0 ? form.cwd : null, prompt: form.prompt } },
        };
      }
    }

    // ONLY A TOUCHED RETRY IS REBUILT. An untouched one rides through the spread above, so a
    // label edit can never re-round a `waitMs` the owner did not touch.
    if (canRetry(node) && (patch.retryMax !== undefined || patch.retryWaitSec !== undefined)) {
      const built = retryOf(form);
      if (built.problem !== null) {
        found.retry = built.problem;
        found.lines.push(built.problem);
      } else {
        const { retry: _old, ...rest } = next;
        next = built.retry === undefined ? rest : { ...rest, retry: built.retry };
      }
    }

    graph = {
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (n.id === id) return next;
        if (attachmentPatch && n.id === attachmentPatch.id) {
          return { ...n, config: { ...n.config, harness: attachmentPatch.harness, model: attachmentPatch.model } };
        }
        return n;
      }),
    };
    if (found.lines.length > 0) problems[id] = found;
  }
  return { graph, problems };
}

// ---------------------------------------------------------------------------
// The draft
// ---------------------------------------------------------------------------

/** The topology draft, plus the fields touched over it. */
export interface GraphDraft extends TopologyDraft {
  patches: NodePatches;
}

interface ServerDoc {
  graph: FlowGraph;
  mtimeMs: number;
}

/** Drop what no longer means anything: a node that is gone, a field back at the graph's own value. */
function prune(patches: NodePatches, topology: FlowGraph, catalog: NodeCatalog | null | undefined): NodePatches {
  const out: NodePatches = {};
  for (const [id, patch] of Object.entries(patches)) {
    const node = topology.nodes.find((n) => n.id === id);
    if (!node) continue;
    const base = formOf(node, topology, typeOfNode(node, catalog));
    const kept: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(patch)) {
      if (field === 'config') {
        const cfg = Object.fromEntries(
          Object.entries(value as Record<string, string | boolean>).filter(([k, v]) => !same(base.config[k], v)),
        );
        if (Object.keys(cfg).length > 0) kept['config'] = cfg;
      } else if (!same((base as unknown as Record<string, unknown>)[field], value)) {
        kept[field] = value;
      }
    }
    if (Object.keys(kept).length > 0) out[id] = kept as NodePatch;
  }
  return out;
}

/**
 * The draft after an edit. `change` names what moved: a new topology (a canvas
 * gesture), new patches (a settings edit), or both. Returns null when nothing
 * differs from the server any more, so an old base cannot make a later edit
 * read as stale. The base mtime is set by the FIRST edit and kept by every
 * later one -- the file the owner started from, which is what a save is
 * checked against.
 */
export function commitDraft(
  cur: GraphDraft | null,
  change: { graph?: FlowGraph; patches?: NodePatches },
  server: ServerDoc,
  catalog: NodeCatalog | null | undefined,
): GraphDraft | null {
  const graph = change.graph ?? cur?.graph ?? server.graph;
  const patches = prune(change.patches ?? cur?.patches ?? {}, graph, catalog);
  if (!isTopologyDirty(server.graph, graph) && Object.keys(patches).length === 0) return null;
  return { graph, patches, baseMtimeMs: cur?.baseMtimeMs ?? server.mtimeMs };
}

/**
 * The ONE write for the whole draft: the document as the toolbar Save sends it.
 *
 * THE WHOLE DOCUMENT, never a picked field list, and `uses` is the CACHED
 * DOCUMENT's array by reference -- never copied, sorted or defaulted. The server
 * refuses ANY difference with a 409, so normalising it here would fail every save
 * with a message about the declaration that reads as a conflict bug. A document
 * whose `uses` is null is a workflow; there is no declaration to send and coercing
 * it to `[]` would invent a permission claim, so this THROWS.
 */
export function graphWrite(doc: FlowDocument, graph: FlowGraph, baseMtimeMs: number): { name: string } & AutomationGraphWrite {
  if (doc.uses === null) {
    throw new Error(`"${doc.name}" declares no uses, which makes it a workflow -- it is edited on the Workflows page.`);
  }
  return { name: doc.name, label: doc.label, uses: doc.uses, nodes: graph.nodes, edges: graph.edges, expectedMtimeMs: baseMtimeMs };
}

/**
 * The file moved on disk since the draft started: a save will be refused. The
 * invariant (a draft is dirty) is why this needs no comparison of graphs -- and
 * why it, unlike `graph-edit#isDraftStale`, also covers a draft that has only
 * touched settings and never changed the topology.
 */
export const isGraphDraftStale = (draft: GraphDraft | null, server: ServerDoc): boolean =>
  draft !== null && draft.baseMtimeMs !== server.mtimeMs;

/**
 * Nodes to mark "unsaved": the ones with a touched field, plus nodes that are new
 * or changed in the topology draft.
 */
export function unsavedNodeIds(server: FlowGraph, draft: GraphDraft | null): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!draft) return ids;
  for (const id of Object.keys(draft.patches)) ids.add(id);
  for (const n of draft.graph.nodes) {
    const was = server.nodes.find((s) => s.id === n.id);
    if (!was || !same(was, n)) ids.add(n.id);
  }
  return ids;
}

/** `Label (id): message`, for the list of what blocks the Save. */
export function problemList(problems: Record<string, NodeProblems>, graph: FlowGraph): Array<{ nodeId: string; label: string; message: string }> {
  const out: Array<{ nodeId: string; label: string; message: string }> = [];
  for (const [nodeId, p] of Object.entries(problems)) {
    const label = graph.nodes.find((n) => n.id === nodeId)?.label ?? nodeId;
    for (const message of p.lines) out.push({ nodeId, label, message });
  }
  return out;
}

/**
 * What the editors receive from the page: the draft's topology (the forms are
 * derived from it, not from the materialized graph, or a half-typed value could
 * not be shown), the touched fields, the way to touch one more, and what is
 * wrong and unsaved.
 */
export interface NodeEditing {
  base: FlowGraph;
  patches: NodePatches;
  onPatch: (nodeId: string, change: NodePatch) => void;
  problems: Record<string, NodeProblems>;
  unsaved: ReadonlySet<string>;
}
