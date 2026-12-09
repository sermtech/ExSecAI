/**
 * The node TYPE registry: which behaviours exist, what they may do, and the
 * load-time checks that make a typed graph safe to run.
 *
 * `node.type` names a behaviour (`set`, `if`, ...); `node.kind` is its structure
 * (`step`, `branch`, ...). The host builds a typed node's body from its `config`
 * the way `host/agent-body.ts` does for an agent step, and this file is that
 * pattern generalised.
 *
 * EVERYTHING KNOWABLE FROM THE FILE IS REFUSED AT LOAD (`graphProblems`), before
 * any node runs: an unknown type, a setting the type does not have, a reference
 * to a node that does not exist or has not run before this one, a reserved word
 * that a node id shadows. The alternative is the same failure at 04:00 halfway
 * through a run that has already sent something.
 *
 * `derivedActions` is what makes `uses` follow the canvas: each typed node (and each
 * agent step, as `agent:<harness>`) reports the outward actions its configuration
 * performs, and the loader adds
 * them to the hand-declared list BEFORE the capabilities are built, so the host
 * wrappers enforce them and the plan prints them exactly as declared ones.
 *
 * Contract: `docs/plans/2026-09-28-visual-automation-builder-phase1-spec.md`, Wave 2.
 */

import { AGENT_CONFIG_KEY, malformedAction } from '../graph/define.ts';
import type { Body } from '../graph/contracts.ts';
import type { Graph, GraphNode } from '../graph/schema.ts';
import { isAgentStep, modelAttachmentOf } from '../host/agent-body.ts';
import { graphAncestry } from '../run/execute.ts';
import { BUILTIN_NODE_TYPES } from './builtin.ts';
import {
  TEMPLATED_KINDS,
  settingsProblems,
  type NodeEnv,
  type NodeType,
} from './node-type.ts';
import { readPathProblem } from './paths.ts';
import { RESERVED_ROOTS, filesIn, referencesIn, type Reference } from './template.ts';

export {
  scopeFor,
  scopeWith,
  settingsProblems,
  type NodeEnv,
  type NodeEnvInput,
  type NodeType,
  type SettingSpec,
} from './node-type.ts';

const TYPES = new Map<string, NodeType>();
for (const t of BUILTIN_NODE_TYPES) {
  if (TYPES.has(t.type)) throw new Error(`node type "${t.type}" is registered twice in builtin.ts`);
  TYPES.set(t.type, t);
}

/** The type named `type`. Throws, listing what exists, on an unknown name. */
export function nodeType(type: string): NodeType {
  const found = TYPES.get(type);
  if (!found) throw new Error(`unknown node type "${type}" (known: ${[...TYPES.keys()].join(', ')})`);
  return found;
}

export function listNodeTypes(): readonly NodeType[] {
  return [...TYPES.values()];
}

/** Build the body of one typed node. The loader calls this from `attachConfigBodies`. */
export function buildTypedBody(node: GraphNode, graph: Graph, env: NodeEnv): Body {
  if (node.type === undefined) throw new Error(`node "${node.id}" has no type`);
  return nodeType(node.type).build(node, graph, env);
}

const typedNodes = (graph: Graph): GraphNode[] => graph.nodes.filter((n) => n.type !== undefined);

/** Untyped config-declared agent steps: the only untyped nodes whose config holds a template. */
const agentSteps = (graph: Graph): GraphNode[] => graph.nodes.filter((n) => n.type === undefined && isAgentStep(n));

/** The agent step's prompt when it is a string; anything else is `readAgentStep`'s to refuse. */
const agentPromptOf = (node: GraphNode): string => {
  const prompt = (node.config?.[AGENT_CONFIG_KEY] as Record<string, unknown>)['prompt'];
  return typeof prompt === 'string' ? prompt : '';
};

/**
 * The actions every typed node performs, plus `file:read` when ANY template in a
 * typed node's settings names `file "x"` (the read happens for whichever type
 * holds the template, so no type has to remember to declare it). Unique, in
 * first-seen order.
 */
export function derivedActions(graph: Graph, llmBackend: string): string[] {
  const out = new Set<string>();
  for (const node of typedNodes(graph)) {
    for (const a of nodeType(node.type!).actions(node, llmBackend)) out.add(a);
    if (filesIn(node.config ?? {}).length > 0) out.add('file:read');
  }
  // A config-declared agent step reads a file for its prompt the same way, and it
  // starts a session on the harness its `model` attachment names -- derived here so
  // adding one on the canvas needs no hand-edited `uses`. A step with NO harness is
  // not derived anything: `readAgentStep` refuses it at load, by name.
  for (const node of agentSteps(graph)) {
    if (filesIn(agentPromptOf(node)).length > 0) out.add('file:read');
    const harness = modelAttachmentOf(node.id, graph)?.config?.['harness'];
    if (typeof harness === 'string' && harness.length > 0) out.add(`agent:${harness}`);
  }
  return [...out];
}

type Ancestry = ReturnType<typeof graphAncestry>;

/**
 * Problems in the `{{ }}` references inside ONE templated value of `node`: a
 * reserved word shadowed by a node id, an unsafe `file "x"` path, `item` outside
 * a loop, a reference to a node that is missing, has no output, or is not an
 * ancestor. `at` names the setting or prompt for the message; `ancestry` is null
 * when the graph's own structure is already reported broken.
 */
function referenceProblems(
  at: string,
  node: GraphNode,
  value: unknown,
  itemOk: boolean,
  ancestry: Ancestry | null,
  byId: ReadonlyMap<string, GraphNode>,
): string[] {
  const problems: string[] = [];
  let refs;
  try {
    refs = referencesIn(value);
  } catch (err) {
    return [`${at}: ${err instanceof Error ? err.message : String(err)}`];
  }
  for (const ref of refs) {
    // A node named like a reserved word would make the same text mean two
    // things; refuse it only when a template actually says that word.
    if (ref.root !== 'node' && byId.has(ref.root) && RESERVED_ROOTS.includes(ref.root)) {
      problems.push(`${at}: "${ref.root}" is ambiguous -- it is a reserved word AND the id of a node; rename the node`);
    }
    if (ref.file !== undefined) {
      const bad = readPathProblem(ref.file);
      if (bad !== null) problems.push(`${at}: file "${ref.file}" ${bad}`);
    }
    if (ref.root === 'item' && !itemOk) {
      problems.push(`${at}: {{ item }} is only available inside a loop body or where the node supplies one (a filter's conditions)`);
    } else if (ref.root === 'previous' || ref.root === 'node') {
      const id = ref.nodeId!;
      const target = byId.get(id);
      if (!target) {
        problems.push(`${at}: references node "${id}", which does not exist (nodes: ${[...byId.keys()].join(', ')})`);
      } else if (target.kind === 'note' || target.kind === 'attachment') {
        problems.push(`${at}: references ${target.kind} "${id}", which produces no output`);
      } else if (ref.root === 'node' && ancestry && !(ancestry.ancestors.get(node.id) ?? []).includes(id)) {
        problems.push(`${at}: references node "${id}", which is not an ancestor of "${node.id}" -- it may not have run yet, so only nodes upstream of this one can be read`);
      }
    }
  }
  return problems;
}

/**
 * Every problem with the typed nodes of `graph` and with the template references
 * in config-declared agent-step prompts, or `[]`. Other untyped nodes are not this
 * function's business (an agent step's other settings are `readAgentStep`'s). Subgraphs are
 * refused a typed node: the loader builds bodies for the top level only, so a
 * typed node inside one would silently run as a pass-through.
 */
export function graphProblems(automationId: string, graph: Graph, llmBackend: string): string[] {
  const problems: string[] = [];

  for (const node of graph.nodes) {
    if (node.kind === 'subgraph' && node.graph) {
      for (const inner of typedNodes(node.graph)) {
        problems.push(`node "${inner.id}" (type ${inner.type}) sits inside subgraph "${node.id}"; typed nodes are supported at the top level only`);
      }
    }
  }

  const typed = typedNodes(graph);
  if (typed.length === 0 && agentSteps(graph).length === 0) return problems;

  let ancestry: Ancestry | null = null;
  try {
    ancestry = graphAncestry(automationId, graph);
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  }

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  for (const node of typed) {
    let type: NodeType;
    try {
      type = nodeType(node.type!);
    } catch (err) {
      problems.push(`node "${node.id}": ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!type.kinds.includes(node.kind)) {
      problems.push(`node "${node.id}" is kind ${node.kind}, but type ${type.type} only fits ${type.kinds.join(' or ')}`);
      continue;
    }

    const shape = settingsProblems(node, type);
    problems.push(...shape);
    problems.push(...type.validate(node, graph));
    // A wrongly shaped setting would only make the reference scan report noise.
    if (shape.length > 0) continue;

    for (const action of type.actions(node, llmBackend)) {
      const bad = malformedAction(action);
      if (bad !== null) problems.push(`node "${node.id}" (type ${type.type}) derives a malformed action: ${bad}`);
    }

    for (const [key, spec] of Object.entries(type.settings)) {
      if (!TEMPLATED_KINDS.includes(spec.kind) || !Object.hasOwn(node.config ?? {}, key)) continue;
      const itemOk = (ancestry?.loopOf.has(node.id) ?? false) || (type.itemSettings ?? []).includes(key);
      problems.push(...referenceProblems(`node "${node.id}" setting "${key}"`, node, node.config![key], itemOk, ancestry, byId));
    }
  }

  // Agent steps carry a template too, and get the SAME check -- one reference
  // checker, not a second one that could disagree about what an ancestor is.
  for (const node of agentSteps(graph)) {
    problems.push(...referenceProblems(
      `agent step "${node.id}" prompt`, node, agentPromptOf(node), ancestry?.loopOf.has(node.id) ?? false, ancestry, byId,
    ));
  }
  return problems;
}

// ---- the reference map (the dashboard's /references route) ----------------------

/** One `{{ }}` reference that reads another node's data, located by the setting that holds it. */
export interface ReferenceLink {
  /** The node the data comes from. Null when no single node is the source (`item` in a filter's conditions, `trigger` with no trigger node). */
  readonly from: string | null;
  /** The node whose setting holds the reference. */
  readonly to: string;
  /** Config key path: `path`, `conditions[0].left`, `agent.prompt`. */
  readonly setting: string;
  /** The reference re-printed from the parser's own output (filters are not shown). */
  readonly expr: string;
  readonly root: 'node' | 'trigger' | 'previous' | 'item';
  /** False when the loader would refuse it; `problem` says why. */
  readonly upstream: boolean;
  readonly problem: string | null;
}

/** A reference re-printed from its parsed form, so nothing outside the parser ever splits `{{ }}` text. */
export function formatReference(ref: Reference): string {
  const tail = ref.path.map((s) => (typeof s === 'number' ? `[${s}]` : `.${s}`)).join('');
  switch (ref.root) {
    case 'node': return `${ref.nodeId}${tail}`;
    case 'previous': return `previous.${ref.nodeId}${tail}`;
    case 'file': return `file ${JSON.stringify(ref.file)}`;
    case 'run':
    case 'automation': return `${ref.root}.folder`;
    default: return `${ref.root}${tail}`;
  }
}

function* stringLeaves(value: unknown, at: string): Generator<[string, string]> {
  if (typeof value === 'string') yield [at, value];
  else if (Array.isArray(value)) for (let i = 0; i < value.length; i++) yield* stringLeaves(value[i], `${at}[${i}]`);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) yield* stringLeaves(v, at === '' ? k : `${at}.${k}`);
  }
}

/**
 * Every data reference held by a typed node's templated settings and by an agent
 * step's prompt -- the SAME places `graphProblems` scans, judged by the same
 * ancestry and `item` rules -- with the setting that holds each. Reads the graph
 * only: nothing runs. A template with a syntax error is reported in `problems`
 * and skipped, so the references that did parse are still returned.
 */
export function graphReferences(automationId: string, graph: Graph): { references: ReferenceLink[]; problems: string[] } {
  const references: ReferenceLink[] = [];
  const problems: string[] = [];
  let ancestry: Ancestry | null = null;
  try {
    ancestry = graphAncestry(automationId, graph);
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const triggerId = graph.nodes.find((n) => n.kind === 'trigger')?.id ?? null;

  const scan = (node: GraphNode, setting: string, text: string, itemOk: boolean): void => {
    let refs: Reference[];
    try {
      refs = referencesIn(text);
    } catch (err) {
      problems.push(`node "${node.id}" setting "${setting}": ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const ref of refs) {
      const expr = formatReference(ref);
      const at = { to: node.id, setting, expr };
      if (ref.root === 'trigger') {
        references.push({ ...at, root: 'trigger', from: triggerId, upstream: true, problem: null });
      } else if (ref.root === 'item') {
        const loop = ancestry?.loopOf.get(node.id) ?? null;
        references.push({
          ...at, root: 'item', from: loop, upstream: itemOk,
          problem: itemOk ? null : '{{ item }} is only available inside a loop body or where the node supplies one',
        });
      } else if (ref.root === 'node' || ref.root === 'previous') {
        const id = ref.nodeId!;
        const target = byId.get(id);
        let problem: string | null = null;
        if (!target) problem = `node "${id}" does not exist`;
        else if (target.kind === 'note' || target.kind === 'attachment') problem = `${target.kind} "${id}" produces no output`;
        else if (ref.root === 'node' && ancestry && !(ancestry.ancestors.get(node.id) ?? []).includes(id)) {
          problem = `node "${id}" is not upstream of "${node.id}"`;
        }
        references.push({ ...at, root: ref.root, from: id, upstream: problem === null, problem });
      }
    }
  };

  for (const node of graph.nodes) {
    if (node.type !== undefined) {
      let type: NodeType;
      try {
        type = nodeType(node.type);
      } catch {
        continue; // graphProblems reports an unknown type; this map has nothing to add
      }
      for (const [key, spec] of Object.entries(type.settings)) {
        if (!TEMPLATED_KINDS.includes(spec.kind) || !Object.hasOwn(node.config ?? {}, key)) continue;
        const itemOk = (ancestry?.loopOf.has(node.id) ?? false) || (type.itemSettings ?? []).includes(key);
        for (const [setting, text] of stringLeaves(node.config![key], key)) scan(node, setting, text, itemOk);
      }
    } else if (isAgentStep(node)) {
      scan(node, `${AGENT_CONFIG_KEY}.prompt`, agentPromptOf(node), ancestry?.loopOf.has(node.id) ?? false);
    }
  }
  return { references, problems };
}
