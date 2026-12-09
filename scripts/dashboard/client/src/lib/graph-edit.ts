/**
 * Pure operations on a `FlowGraph` draft: connect, disconnect, add and remove
 * nodes, and validate a new id.
 *
 * ---------------------------------------------------------------------------
 * WHY PURE
 * ---------------------------------------------------------------------------
 *
 * The canvas holds a DRAFT graph with Save/Discard (`docs/plans/2026-09-26-
 * automation-topology-editing.md`, E2). Every gesture -- a drag from an output
 * handle, a Delete keypress, "Add node > Agent step" -- is one of these
 * functions applied to the current draft, returning a NEW graph rather than
 * mutating the one on screen. That is what makes Discard a single assignment
 * back to `doc.graph` and Save a single PUT of whatever this produced, with no
 * separate "did the canvas actually change anything" bookkeeping anywhere else.
 *
 * ---------------------------------------------------------------------------
 * REFUSALS ARE VALUES, NOT EXCEPTIONS
 * ---------------------------------------------------------------------------
 *
 * `connect` and `removeNodes` can fail for reasons a user caused (a self-loop,
 * a duplicate edge, deleting the trigger) and the caller needs the reason to
 * show it, not a exception to catch. `EditOutcome` says which happened.
 *
 * ---------------------------------------------------------------------------
 * HANDLE IDS ARE THE WIRE FORMAT FOR PORTS
 * ---------------------------------------------------------------------------
 *
 * `lib/flow-graph.ts` encodes a source port as `out-<kind>-<port>` and a target
 * port as `in-<inputPort>`. `connect` and `removeEdges` both parse that same
 * format, because a dragged connection and a deleted one must agree on what a
 * handle id means.
 */

import { outHandlesOf } from './flow-graph';
import {
  FLOW_EDGE_KINDS, type CatalogType, type FlowEdge, type FlowEdgeKind, type FlowGraph, type FlowNode,
} from './types';

export type EditOutcome =
  | { ok: true; graph: FlowGraph }
  | { ok: false; reason: string };

/** A node id may start with a letter or digit and hold only `. _ -` after that -- the run record's own rule, enforced here before a save ever reaches it. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The attachment id an "Agent step" gets. Mirrors the engine's own `agentModelId`, but with a dash: the exact shape `check-automation-bodies.js`'s fixtures and the server topology tests use for a canvas-authored agent step. */
export const agentModelId = (id: string): string => `${id}-model`;

interface ConnectParams {
  source: string;
  sourceHandle: string | null | undefined;
  target: string;
  targetHandle: string | null | undefined;
}

/** An edge as React Flow hands it to `onEdgesDelete` -- the fields this needs and nothing more, so no React Flow import is needed here. */
export interface RemovableEdge {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

function parseSourceHandle(handle: string | null | undefined): { kind: FlowEdgeKind; port: number } | null {
  if (!handle) return null;
  const m = /^out-([a-zA-Z]+)-(\d+)$/.exec(handle);
  if (!m) return null;
  const kind = m[1];
  if (!(FLOW_EDGE_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as FlowEdgeKind, port: Number(m[2]) };
}

function parseTargetHandle(handle: string | null | undefined): { inputPort: number } | null {
  if (!handle) return null;
  const m = /^in-(\d+)$/.exec(handle);
  if (!m) return null;
  return { inputPort: Number(m[1]) };
}

function sameEdge(a: Pick<FlowEdge, 'from' | 'to' | 'kind' | 'port' | 'inputPort'>, b: typeof a): boolean {
  return a.from === b.from && a.to === b.to && a.kind === b.kind && a.port === b.port && a.inputPort === b.inputPort;
}

/**
 * Add an edge from a dragged connection.
 *
 * Refuses a self-loop, an unparseable handle pair, an endpoint that is not a
 * node in this graph, and an edge that already exists -- each with the reason,
 * so the canvas can say why the drop did nothing rather than silently eating it.
 */
export function connect(graph: FlowGraph, params: ConnectParams): EditOutcome {
  const { source, target } = params;
  if (source === target) return { ok: false, reason: 'A node cannot connect to itself.' };
  if (!graph.nodes.some((n) => n.id === source)) return { ok: false, reason: `"${source}" is not a node in this graph.` };
  if (!graph.nodes.some((n) => n.id === target)) return { ok: false, reason: `"${target}" is not a node in this graph.` };

  const from = parseSourceHandle(params.sourceHandle);
  if (!from) return { ok: false, reason: `"${params.sourceHandle ?? ''}" is not a port this can leave from.` };
  const to = parseTargetHandle(params.targetHandle);
  if (!to) return { ok: false, reason: `"${params.targetHandle ?? ''}" is not a port this can arrive at.` };

  const edge: FlowEdge = { from: source, to: target, kind: from.kind, port: from.port, inputPort: to.inputPort };
  if (graph.edges.some((e) => sameEdge(e, edge))) {
    return { ok: false, reason: `"${source}" is already connected to "${target}" on that port.` };
  }

  return { ok: true, graph: { ...graph, edges: [...graph.edges, edge] } };
}

/**
 * Remove the given edges, identified the way React Flow hands them back on
 * delete: by their endpoints and handle ids, not by an id of their own --
 * `graphToFlow` synthesises a React Flow edge id per render and it is not a
 * stable key to remove by.
 */
export function removeEdges(graph: FlowGraph, edges: RemovableEdge[]): FlowGraph {
  const targets = edges
    .map((e) => {
      const from = parseSourceHandle(e.sourceHandle);
      const to = parseTargetHandle(e.targetHandle);
      if (!from || !to) return null;
      return { from: e.source, to: e.target, kind: from.kind, port: from.port, inputPort: to.inputPort };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);

  if (targets.length === 0) return graph;
  return { ...graph, edges: graph.edges.filter((e) => !targets.some((t) => sameEdge(e, t))) };
}

/**
 * Why this batch of nodes may NOT be removed, or null. The one rule (the trigger
 * stays) lives here so the canvas can ask BEFORE React Flow deletes anything --
 * a refusal after the fact leaves the connected edges already gone.
 */
export function nodeRemovalRefusal(graph: FlowGraph, ids: readonly string[]): string | null {
  const idSet = new Set(ids);
  const trigger = graph.nodes.find((n) => idSet.has(n.id) && n.kind === 'trigger');
  return trigger ? `"${trigger.id}" is the trigger and cannot be removed.` : null;
}

/**
 * Remove nodes and every edge touching them.
 *
 * Refuses the whole batch if it includes the trigger: a graph with no trigger
 * cannot fire, and the run record already treats it as the one node every
 * other kind is reachable from.
 */
export function removeNodes(graph: FlowGraph, ids: string[]): EditOutcome {
  const idSet = new Set(ids);
  const refusal = nodeRemovalRefusal(graph, ids);
  if (refusal) return { ok: false, reason: refusal };

  return {
    ok: true,
    graph: {
      ...graph,
      nodes: graph.nodes.filter((n) => !idSet.has(n.id)),
      edges: graph.edges.filter((e) => !idSet.has(e.from) && !idSet.has(e.to)),
    },
  };
}

/**
 * Is `id` usable as a NEW node id in `graph`? Returns the reason it is not, or
 * null. The same `^[A-Za-z0-9][A-Za-z0-9._-]*$` the run record enforces at
 * start, checked here so a bad id is a 422 at save, not a 04:00 surprise.
 */
export function validateNewId(graph: FlowGraph, id: string): string | null {
  const trimmed = id.trim();
  if (trimmed.length === 0) return 'Name the node.';
  if (!ID_PATTERN.test(trimmed)) {
    return 'Ids may start with a letter or a number and contain only letters, numbers, ".", "_" and "-".';
  }
  if (graph.nodes.some((n) => n.id === trimmed)) return `"${trimmed}" is already used in this graph.`;
  return null;
}

/**
 * "Add node > Agent step": a `step` with `config.agent`, PLUS a `model`
 * attachment and the `model` edge that feeds it -- the exact shape
 * `host/agent-body.ts#readAgentStep` reads and `test/automation-graph-topology
 * .test.js` proves the loader accepts with no body at all.
 *
 * TWO THINGS `readAgentStep` REFUSES, so this refuses them FIRST rather than
 * producing a node the next save would 422 on:
 *
 *   - an empty prompt. A config-declared agent step carries a literal prompt;
 *     there is no default one, so the caller must collect it up front.
 *   - no harness. The server now DERIVES `agent:<harness>` into `uses` from the
 *     step (Phase 3, spec A2), so any installed harness may be named; the
 *     caller offers `GET /api/agent-harnesses`, not `declaredAgentHarnesses`.
 */
export function addAgentStep(
  graph: FlowGraph,
  id: string,
  options: {
    harness: string;
    prompt: string;
    /** The catalog starter's `agent` settings, when there is one. `prompt` always wins. */
    base?: Record<string, unknown>;
  },
): EditOutcome {
  const reason = validateNewId(graph, id);
  if (reason) return { ok: false, reason };
  if (options.prompt.trim().length === 0) {
    return { ok: false, reason: 'An agent step needs a prompt; there is no default one.' };
  }
  if (options.harness.trim().length === 0) {
    return { ok: false, reason: 'An agent step needs a harness.' };
  }
  const nodeId = id.trim();
  const modelId = agentModelId(nodeId);
  if (graph.nodes.some((n) => n.id === modelId)) {
    return { ok: false, reason: `"${modelId}" is already used in this graph.` };
  }

  const step: FlowNode = {
    id: nodeId, kind: 'step', label: nodeId,
    config: { agent: { access: 'read-only', cwd: null, ...options.base, prompt: options.prompt } },
  };
  const model: FlowNode = {
    id: modelId, kind: 'attachment', label: modelId,
    config: { harness: options.harness, model: null },
  };
  const edge: FlowEdge = { from: modelId, to: nodeId, kind: 'model', port: 0, inputPort: 0 };

  return { ok: true, graph: { ...graph, nodes: [...graph.nodes, step, model], edges: [...graph.edges, edge] } };
}

/**
 * Harnesses this automation may run an agent step on, per its OWN `uses` --
 * every `agent:<harness>` entry, harness only. `doc.uses === null` (a
 * workflow) yields none, which is correct: a workflow has no `uses` to derive
 * from and its canvas is not editable anyway.
 */
export function declaredAgentHarnesses(uses: string[] | null): string[] {
  if (!uses) return [];
  return uses
    .filter((u) => u.startsWith('agent:'))
    .map((u) => u.slice('agent:'.length))
    .filter((h) => h.length > 0);
}

/** "Add node > Merge": a fan-in with no configuration of its own. */
export function addMerge(graph: FlowGraph, id: string): EditOutcome {
  const reason = validateNewId(graph, id);
  if (reason) return { ok: false, reason };
  const nodeId = id.trim();
  return { ok: true, graph: { ...graph, nodes: [...graph.nodes, { id: nodeId, kind: 'merge', label: nodeId }] } };
}

/** "Add node > Note": the author's own annotation. Carries no edges. */
export function addNote(graph: FlowGraph, id: string): EditOutcome {
  const reason = validateNewId(graph, id);
  if (reason) return { ok: false, reason };
  const nodeId = id.trim();
  return {
    ok: true,
    graph: { ...graph, nodes: [...graph.nodes, { id: nodeId, kind: 'note', label: nodeId, config: { text: '' } }] },
  };
}

/**
 * "Add node > From code": place a body that already exists in `bodies.ts` but
 * has no node yet. CODE FIRST is the rule this exists for -- see
 * `bodiesWithoutNodes` -- so this node carries no `config` at all; its body is
 * what gives it work.
 */
export function addFromCode(graph: FlowGraph, id: string, kind: 'step' | 'branch'): EditOutcome {
  const reason = validateNewId(graph, id);
  if (reason) return { ok: false, reason };
  const nodeId = id.trim();
  return { ok: true, graph: { ...graph, nodes: [...graph.nodes, { id: nodeId, kind, label: nodeId }] } };
}

/**
 * Body ids in `bodies.ts` with no node in this graph -- "code first, then
 * place it" (E2 design decision 1). `outlineIds` is `bodies.data.outline
 * .bodies.map(b => b.id)`, already fetched by the page for the "has a body"
 * marker on every card.
 */
export function bodiesWithoutNodes(graph: FlowGraph, outlineIds: string[]): string[] {
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  return outlineIds.filter((id) => !nodeIds.has(id));
}

/** Deep-equal over plain JSON-shaped values: objects, arrays and primitives. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const aKeys = Object.keys(ao);
  const bKeys = Object.keys(bo);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => deepEqual(ao[k], bo[k]));
}

/**
 * Has the draft's TOPOLOGY (its nodes or edges) diverged from the server's?
 *
 * Used to decide whether Save/Discard show at all, and whether the inspector's
 * own config save must be blocked -- both write the whole document, and a
 * config save issued while the draft holds an unsaved node addition would
 * silently drop that addition rather than being refused as stale (design
 * decision 3 in the E2 plan).
 */
export function isTopologyDirty(server: FlowGraph, draft: FlowGraph): boolean {
  return !deepEqual(server.nodes, draft.nodes) || !deepEqual(server.edges, draft.edges);
}

/**
 * The canvas's unsaved topology edit, and the `graph.json` mtime it STARTED
 * from -- which is what a save must be checked against. The graph query
 * refetches on every stream event, so the server's mtime moves under a draft
 * when the file is edited elsewhere; sending that fresh mtime would pass the
 * server's 409 and silently overwrite the other edit.
 */
export interface TopologyDraft {
  graph: FlowGraph;
  baseMtimeMs: number;
}

interface ServerGraph {
  graph: FlowGraph;
  mtimeMs: number;
}

/**
 * The draft after an edit produced `graph`. The base is set by the FIRST edit
 * and kept by every later one; an edit that lands back on the server's graph
 * drops the draft, so an old base cannot make a later edit read as stale.
 */
export function applyDraft(current: TopologyDraft | null, graph: FlowGraph, server: ServerGraph): TopologyDraft | null {
  if (!isTopologyDirty(server.graph, graph)) return null;
  return { graph, baseMtimeMs: current?.baseMtimeMs ?? server.mtimeMs };
}

/** The file moved on disk since the draft started, and the draft still differs from it: a save will be refused. */
export function isDraftStale(draft: TopologyDraft | null, server: ServerGraph): boolean {
  return draft !== null && draft.baseMtimeMs !== server.mtimeMs && isTopologyDirty(server.graph, draft.graph);
}

/**
 * Would `choices` be accepted by the engine's `decide` check: two or more, none
 * empty, none twice (case and spacing ignored)? The reason it would not, or null.
 */
export function choicesProblem(choices: string[]): string | null {
  if (choices.length < 2) return 'A decision needs at least two choices.';
  const seen = new Set<string>();
  for (const c of choices) {
    if (c.trim() === '') return 'Every choice needs text.';
    const key = c.trim().toLowerCase();
    if (seen.has(key)) return `"${c.trim()}" is listed twice (case and spacing ignored); the model could never pick both.`;
    seen.add(key);
  }
  return null;
}

/** The extras a catalog type needs that its `starter` cannot supply. */
export interface TypedNodeExtras {
  /** The agent's prompt (`config.agent.prompt`). Every other type's prompt is a setting, in `settings`. */
  prompt?: string;
  /** Values for the required settings the starter leaves empty (`typedNodeAsks(...).settings`), by key. */
  settings?: Record<string, TypedAnswer>;
  /** A `choices`-mode type's outputs. */
  choices?: string[];
  /** An agent step's harness. */
  harness?: string;
}

/** What "Add node" collects for one asked setting: text, or the finished condition rows of a `conditions` setting. */
export type TypedAnswer = string | Record<string, unknown>[];

/** One setting "Add node" must ask for: what the form needs to render its field. */
export interface AskedSetting {
  key: string;
  label: string;
  kind: 'template' | 'text' | 'choice' | 'conditions';
  choices?: string[];
}

const isEmptyText = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * Is a setting's value in a starter absent, or blank? Text is blank when empty;
 * a `conditions` list is blank when it has no rows or any row has an empty left
 * side -- the loader refuses an empty side, so such a starter is a request for
 * the user to fill the row in, not a value.
 */
const isBlank = (setting: { kind: string }, v: unknown): boolean => {
  if (v === undefined) return true;
  if (setting.kind === 'template' || setting.kind === 'text') return isEmptyText(v);
  if (setting.kind === 'conditions') {
    return !Array.isArray(v) || v.length === 0
      || v.some((row) => typeof row !== 'object' || row === null || isEmptyText((row as Record<string, unknown>)['left']));
  }
  return false;
};

/**
 * What "Add node" must ASK for a catalog type -- exactly what its `starter`
 * cannot supply, and nothing else (spec B), driven by the catalog and by no type
 * name: every REQUIRED template, text or choice setting the starter leaves blank
 * (`file.path`, `notify.text`, a write's `prompt`), the choices of a
 * `choices`-mode type, and -- for the agent, whose prompt lives in
 * `config.agent` -- a prompt and a harness. A required `conditions` setting is
 * asked too when the starter leaves it empty (an `if` must not default to a test
 * that is always true). A required setting of another kind (fields, ...) is not
 * asked: the starter supplies those, and `addTypedNode` refuses a catalog whose
 * starter does not.
 */
export function typedNodeAsks(catalogType: CatalogType): {
  settings: AskedSetting[];
  prompt: boolean;
  choices: boolean;
  harness: boolean;
} {
  const agent = catalogType.type === 'agent';
  const asked: AskedSetting[] = [];
  for (const [key, setting] of Object.entries(catalogType.settings)) {
    if (!setting.required || agent) continue;
    if (setting.kind !== 'template' && setting.kind !== 'text' && setting.kind !== 'choice' && setting.kind !== 'conditions') continue;
    if (!isBlank(setting, catalogType.starter.config[key])) continue;
    asked.push({
      key,
      label: setting.label,
      kind: setting.kind,
      ...(setting.kind === 'choice' ? { choices: setting.choices ?? [] } : {}),
    });
  }
  return {
    settings: asked,
    prompt: agent,
    choices: catalogType.outputs.mode === 'choices',
    harness: agent,
  };
}

/**
 * "Add node > <a catalog type>": build the node from the type's `starter` --
 * kind, outputs and config as the engine's registry says a fresh node looks --
 * plus only what the starter cannot know: an id, the required settings it leaves
 * blank, a decision's choices, an agent's harness and prompt.
 *
 * REFUSES rather than producing a node the next save would 422 on: a starter
 * whose kind the type does not fit, a required setting neither the starter nor
 * `extras.settings` supplies, and choices the engine would reject. A required
 * setting the starter cannot supply and `typedNodeAsks` cannot ask for is a broken
 * CATALOG (spec A1 promises every required setting present), and saying so
 * beats adding a node that cannot load.
 *
 * The agent pseudo-type builds the same config-declared step `addAgentStep`
 * does, model attachment included -- one shape, one writer.
 */
export function addTypedNode(
  graph: FlowGraph,
  catalogType: CatalogType,
  id: string,
  extras: TypedNodeExtras = {},
): EditOutcome {
  const reason = validateNewId(graph, id);
  if (reason) return { ok: false, reason };
  const { starter } = catalogType;
  if (!catalogType.kinds.includes(starter.kind)) {
    return {
      ok: false,
      reason: `The catalog starter for "${catalogType.type}" is kind ${starter.kind}, which the type does not fit (${catalogType.kinds.join(', ')}).`,
    };
  }

  if (catalogType.type === 'agent') {
    const base = starter.config['agent'];
    if (typeof base !== 'object' || base === null || Array.isArray(base)) {
      return { ok: false, reason: 'The catalog starter for "agent" has no config.agent, so there is nothing to build the step from.' };
    }
    return addAgentStep(graph, id, {
      harness: extras.harness ?? '',
      prompt: extras.prompt ?? (typeof (base as Record<string, unknown>)['prompt'] === 'string' ? (base as Record<string, string>)['prompt'] : ''),
      base: base as Record<string, unknown>,
    });
  }

  const config: Record<string, unknown> = structuredClone(starter.config);
  for (const [key, value] of Object.entries(extras.settings ?? {})) {
    if (!Object.hasOwn(catalogType.settings, key)) {
      return { ok: false, reason: `"${key}" is not a setting of ${catalogType.label}.` };
    }
    config[key] = value;
  }
  for (const [key, setting] of Object.entries(catalogType.settings)) {
    if (!setting.required || !isBlank(setting, config[key])) continue;
    return {
      ok: false,
      reason: key === 'prompt'
        ? `A ${catalogType.label} node needs a prompt; there is no default one.`
        : `"${setting.label}" is required and the catalog starter for "${catalogType.type}" does not supply it.`,
    };
  }

  let outputs: string[] | undefined;
  if (catalogType.outputs.mode === 'choices') {
    outputs = (extras.choices ?? []).map((c) => c.trim());
    const bad = choicesProblem(outputs);
    if (bad) return { ok: false, reason: bad };
  } else if (catalogType.outputs.mode === 'fixed') {
    outputs = [...(starter.outputs ?? catalogType.outputs.fixed ?? [])];
  }

  const nodeId = id.trim();
  const node: FlowNode = {
    id: nodeId,
    kind: starter.kind as FlowNode['kind'],
    type: catalogType.type,
    label: nodeId,
    ...(outputs ? { outputs } : {}),
    config,
  };
  return { ok: true, graph: { ...graph, nodes: [...graph.nodes, node] } };
}

/**
 * One row of a choices editor: its text, and the index it had in the node's
 * outputs when editing began (null for a row added since). IDENTITY, not text,
 * is what decides whether an edge survives -- removing "later" from
 * [a, later, c] and renaming "later" to "c" produce the same list, and only the
 * rows know which one happened.
 */
export interface ChoiceItem {
  text: string;
  from: number | null;
}

/** The rows for a node's current outputs. */
export const choiceItems = (outputs: string[]): ChoiceItem[] => outputs.map((text, from) => ({ text, from }));

/**
 * Replace a `choices`-mode node's outputs (a `decide`'s choices). Edges refer to
 * a port BY INDEX, so a choice can be renamed in place and new ones added, but a
 * choice whose port has an outgoing edge may not be REMOVED or MOVED (which
 * includes being pushed down by removing an earlier one) -- either would
 * silently re-point the edge at a different choice. Refused with the reason, and
 * the edge named, so the owner deletes or re-wires it first.
 */
export function setChoices(graph: FlowGraph, nodeId: string, items: ChoiceItem[]): EditOutcome {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return { ok: false, reason: `"${nodeId}" is not a node in this graph.` };
  const next = items.map((it) => it.text.trim());
  const bad = choicesProblem(next);
  if (bad) return { ok: false, reason: bad };

  const old = node.outputs ?? [];
  for (let i = 0; i < old.length; i++) {
    const edge = graph.edges.find((e) => e.from === nodeId && e.kind === 'main' && e.port === i);
    if (!edge) continue;
    const at = items.findIndex((it) => it.from === i);
    if (at === -1) {
      return { ok: false, reason: `"${old[i]}" cannot be removed: it leads to "${edge.to}". Delete that edge on the canvas first.` };
    }
    if (at !== i) {
      return { ok: false, reason: `"${old[i]}" cannot move: it leads to "${edge.to}" by position. Delete that edge on the canvas first.` };
    }
  }
  return {
    ok: true,
    graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === nodeId ? { ...n, outputs: next } : n)) },
  };
}

/** Where an "add" is wired from: an output handle of an existing node (`out-<kind>-<port>`). */
export interface WireFrom {
  nodeId: string;
  sourceHandle: string;
}

/** Kinds that emit no data, so nothing wires FROM them (`addAndConnect` refuses both). */
const NO_OUTPUT_KINDS: ReadonlySet<string> = new Set(['note', 'attachment']);

/**
 * WHERE A TOOLBAR "ADD NODE" ATTACHES, so the next Save is not refused for a node
 * nothing reaches. Only an UNWIRED MAIN handle counts (never an error port: an
 * `out-error-1` sorts before `out-main-0`, so the lowest id is the wrong pick).
 * Rules, in order: (1) the selected node's lowest free main port; (2) else the
 * ONE free main port in the whole graph (a chain's tail, a blank trigger);
 * (3) else null -- two candidates is a guess, and the menu says "not connected".
 * The port rule is `outHandlesOf`'s, not restated here.
 */
export function defaultWireFrom(graph: FlowGraph, selectedId: string | null): WireFrom | null {
  const freeMain = (node: FlowNode): WireFrom[] => (NO_OUTPUT_KINDS.has(node.kind)
    ? []
    : outHandlesOf(node, graph.edges)
      .filter((h) => h.kind === 'main' && !h.wired)
      .sort((a, b) => a.port - b.port)
      .map((h) => ({ nodeId: node.id, sourceHandle: h.id })));
  const selected = selectedId === null ? undefined : graph.nodes.find((n) => n.id === selectedId);
  if (selected) {
    const own = freeMain(selected);
    if (own.length > 0) return own[0];
  }
  const all = graph.nodes.flatMap(freeMain);
  return all.length === 1 ? all[0] : null;
}

/**
 * ADD A NODE AND WIRE IT, as ONE outcome (spec E3): `add` builds the node through
 * the ordinary add flow (required settings and all), then the edge from `from` to
 * the new node's first input is added -- or NOTHING is, so a refusal never leaves
 * an unwired node behind and one call is one draft change.
 *
 * `newId` is the id the request asked for; the caller's `add` may create more than
 * one node (an agent step brings its model attachment) but only this one is wired.
 * Refuses: a source that is not in the graph, a note or an attachment (neither
 * emits data), a handle the source does not have, and a new node that takes no
 * input (a note).
 */
export function addAndConnect(
  graph: FlowGraph,
  from: WireFrom,
  newId: string,
  add: (g: FlowGraph) => EditOutcome,
): EditOutcome {
  const source = graph.nodes.find((n) => n.id === from.nodeId);
  if (!source) return { ok: false, reason: `"${from.nodeId}" is not a node in this graph.` };
  if (source.kind === 'note' || source.kind === 'attachment') {
    return { ok: false, reason: `A ${source.kind} has no output to wire from.` };
  }
  if (!outHandlesOf(source, graph.edges).some((h) => h.id === from.sourceHandle)) {
    return { ok: false, reason: `"${from.sourceHandle}" is not an output of "${source.id}".` };
  }
  const added = add(graph);
  if (!added.ok) return added;
  const created = added.graph.nodes.find((n) => n.id === newId.trim());
  if (!created) return { ok: false, reason: `"${newId.trim()}" was not added, so there is nothing to wire.` };
  if (created.kind === 'note') return { ok: false, reason: 'A note takes no connections, so it cannot be wired.' };
  return connect(added.graph, { source: from.nodeId, sourceHandle: from.sourceHandle, target: created.id, targetHandle: 'in-0' });
}

/**
 * INSERT A NODE ON AN EDGE (the "+" an edge shows on hover, canvas slice 4), as ONE
 * outcome: the edge goes, the node is added, and `source -> new -> target` is wired --
 * or NOTHING changes. The source keeps the port the edge left from (an error edge stays
 * an error edge); the new node feeds the target from its first main output into the
 * input the edge arrived at. The add itself is `addAndConnect`'s, refusals and all.
 */
export function insertBetween(
  graph: FlowGraph,
  edge: RemovableEdge,
  newId: string,
  add: (g: FlowGraph) => EditOutcome,
): EditOutcome {
  const without = removeEdges(graph, [edge]);
  if (without.edges.length === graph.edges.length) {
    return { ok: false, reason: `The connection from "${edge.source}" to "${edge.target}" is no longer in this graph.` };
  }
  const wired = addAndConnect(without, { nodeId: edge.source, sourceHandle: edge.sourceHandle ?? '' }, newId, add);
  if (!wired.ok) return wired;
  return connect(wired.graph, { source: newId.trim(), sourceHandle: 'out-main-0', target: edge.target, targetHandle: edge.targetHandle });
}

export type DuplicateOutcome =
  | { ok: true; graph: FlowGraph; id: string }
  | { ok: false; reason: string };

/**
 * DUPLICATE a node: a new id, the same kind, type and settings, NO edges -- the
 * copy is a loose card to wire by hand, because copying the wiring would make the
 * original's inputs fire it twice and its outputs fire twice as much.
 *
 * ONE exception, and it is configuration rather than wiring: an agent step's
 * harness and model live on a `model` ATTACHMENT node feeding it, so the copy gets
 * its own attachment (`<id>-model`) and the `model` edge, or it would be an agent
 * step the loader refuses.
 *
 * Refuses the trigger (a graph has one), an attachment (it belongs to its step),
 * and a node whose body is code in `bodies.ts` (a copy would have no body, and a
 * body-less step runs as a pass-through that reports success).
 */
export function duplicateNode(graph: FlowGraph, id: string, options: { bodyIds?: ReadonlySet<string> } = {}): DuplicateOutcome {
  const source = graph.nodes.find((n) => n.id === id);
  if (!source) return { ok: false, reason: `"${id}" is not a node in this graph.` };
  if (source.kind === 'trigger') return { ok: false, reason: 'A graph has one trigger; it cannot be duplicated.' };
  if (source.kind === 'attachment') return { ok: false, reason: 'An attachment belongs to its step; duplicate the step instead.' };
  if (options.bodyIds?.has(id)) {
    return { ok: false, reason: `"${id}" is code in bodies.ts; a copy would have no body. Add the body first, then place it.` };
  }

  let newId = '';
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? `${id}-copy` : `${id}-copy${n}`;
    if (validateNewId(graph, candidate) === null && (source.kind !== 'step' || validateNewId(graph, agentModelId(candidate)) === null)) {
      newId = candidate;
      break;
    }
  }

  const copy: FlowNode = { ...structuredClone(source), id: newId, label: source.label === source.id ? newId : `${source.label} (copy)` };
  const nodes = [...graph.nodes, copy];
  const edges = [...graph.edges];

  const attachmentEdge = graph.edges.find((e) => e.kind === 'model' && e.to === id);
  const attachment = attachmentEdge ? graph.nodes.find((n) => n.id === attachmentEdge.from) : undefined;
  if (attachment) {
    const modelId = agentModelId(newId);
    nodes.push({ ...structuredClone(attachment), id: modelId, label: modelId });
    edges.push({ ...attachmentEdge!, from: modelId, to: newId });
  }
  return { ok: true, graph: { ...graph, nodes, edges }, id: newId };
}
