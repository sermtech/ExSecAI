/**
 * A CONFIG-DECLARED agent step as a step body.
 *
 * Sibling of `ralph-body.ts`, and there for the same reason: a node whose
 * behaviour is fully described by its configuration does not need a hand-written
 * body, and giving it one would put the configuration in two places. A workflow
 * branch is `{agent, model, maxIterations, ...}` in `workflow.json` and the host
 * builds `ralphBody` from it. An agent step is `{harness, access, model, cwd,
 * prompt}` in `graph.json` and the host builds this from it.
 *
 * THAT IS WHAT MAKES MODEL, HARNESS AND ACCESS EDITABLE ON A CANVAS. They are
 * data in the graph, not literals inside a function, so changing one is a write
 * to `graph.json` and touches no code at all.
 *
 * ---------------------------------------------------------------------------
 * THE SHAPE IS `makeAgent`'s, NOT A SECOND ONE
 * ---------------------------------------------------------------------------
 *
 * `define.ts#makeAgent` already decided where an agent step's facts live, and
 * this reads exactly that layout:
 *
 *   the `model` ATTACHMENT joined by a `model` edge  ->  harness, model
 *   the step's `config.agent`                        ->  access, cwd, timeoutMinutes
 *
 * So a step authored in code and a step drawn on a canvas produce the same graph,
 * and one renderer, one plan and one validator serve both. The only field this
 * adds is `config.agent.prompt`, which `makeAgent` takes as a FUNCTION -- a
 * function cannot live in JSON, so here it is a literal string.
 *
 * ---------------------------------------------------------------------------
 * THE PROMPT IS A TEMPLATE, THE ANSWER MAY BE JSON
 * ---------------------------------------------------------------------------
 *
 * `config.agent.prompt` may hold `{{ }}` references (`nodes/template.ts`), resolved
 * against the run's scope just before the session, so a canvas-drawn agent step can
 * read what came before it. A prompt with no `{{` is passed through untouched --
 * the resolver is not even called -- so every prompt written before this existed
 * runs byte-for-byte as it did, and needs no env. Every reference is checked at
 * LOAD by `nodes/registry.ts#graphProblems`, with the checker typed nodes use.
 *
 * `config.agent.output` (`text` | `json`) and `config.agent.schema` mean what they
 * mean on the `write` node: the final text is parsed and validated, and ONE retry
 * quotes the problems (`nodes/model-answer.ts`). HERE THE RETRY IS A SECOND AGENT
 * SESSION, which costs real money, so the returned `costUsd` and `turns` add both.
 */

import type { Ctx, StepBody } from '../graph/contracts.ts';
import {
  AGENT_ACCESS_TIERS,
  AGENT_CONFIG_KEY,
  type AgentAccess,
  type AgentRunner,
  type AgentSpec,
} from '../graph/define.ts';
import type { Graph, GraphNode, NodeId } from '../graph/schema.ts';
import { schemaProblems, type JsonSchema } from '../nodes/json-answer.ts';
import { askForJson, promptText } from '../nodes/model-answer.ts';
import { scopeWith, type NodeEnv } from '../nodes/node-type.ts';
import { resolveTemplate } from '../nodes/template.ts';

/** The declared settings of a config-driven agent step, once validated. */
export interface AgentStepConfig {
  readonly spec: AgentSpec;
  readonly prompt: string;
  /** `json` asks for a schema-checked answer; absent or `text` returns the run as is. */
  readonly output?: 'json';
  readonly schema?: JsonSchema;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Does this node declare itself a config-driven agent step? */
export function isAgentStep(node: GraphNode): boolean {
  return node.kind === 'step' && isRecord(node.config?.[AGENT_CONFIG_KEY]);
}

/**
 * Read an agent step's settings out of the graph.
 *
 * THROWS by name on anything missing or wrong. This runs at LOAD time, before a
 * single node executes, which is the difference between "this automation is
 * misconfigured" and "the third node failed at 04:00 and the error went down an
 * error edge as a degraded success".
 */
export function readAgentStep(node: GraphNode, graph: Graph): AgentStepConfig {
  const raw = node.config?.[AGENT_CONFIG_KEY];
  if (!isRecord(raw)) {
    throw new Error(`agent step "${node.id}" has no config.${AGENT_CONFIG_KEY} object`);
  }

  const attachment = modelAttachmentOf(node.id, graph);
  const harness = attachment?.config?.['harness'];
  if (typeof harness !== 'string' || harness.length === 0) {
    throw new Error(
      `agent step "${node.id}" names no harness. It comes from the "model" attachment wired to ` +
      'this node (config.harness on that node) -- there is no default, because which agent runs ' +
      'your work is not a detail.',
    );
  }

  const access = raw['access'];
  if (!(AGENT_ACCESS_TIERS as readonly unknown[]).includes(access)) {
    throw new Error(
      `agent step "${node.id}" declares access "${String(access)}". It must be one of ` +
      `${AGENT_ACCESS_TIERS.join(', ')} -- an agent step must state how much it may do.`,
    );
  }

  const prompt = raw['prompt'];
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new Error(
      `agent step "${node.id}" has no config.${AGENT_CONFIG_KEY}.prompt. A config-declared agent ` +
      'step carries a literal prompt; one that must compute its prompt belongs in bodies.ts.',
    );
  }

  const cwd = raw['cwd'];
  if (cwd !== undefined && cwd !== null && typeof cwd !== 'string') {
    throw new Error(`agent step "${node.id}" has a non-string config.${AGENT_CONFIG_KEY}.cwd`);
  }

  const timeoutMinutes = raw['timeoutMinutes'];
  if (timeoutMinutes !== undefined && (typeof timeoutMinutes !== 'number' || !(timeoutMinutes > 0))) {
    throw new Error(
      `agent step "${node.id}" has a non-positive config.${AGENT_CONFIG_KEY}.timeoutMinutes`,
    );
  }

  const output = raw['output'];
  if (output !== undefined && output !== 'text' && output !== 'json') {
    throw new Error(`agent step "${node.id}" declares output "${String(output)}"; it must be text or json`);
  }
  const hasSchema = Object.hasOwn(raw, 'schema');
  if (output === 'json' && !hasSchema) {
    throw new Error(`agent step "${node.id}" declares output json but needs a schema to check the answer against`);
  }
  if (output !== 'json' && hasSchema) {
    throw new Error(`agent step "${node.id}" has a schema but its output is not json; the schema would check nothing`);
  }
  if (hasSchema) {
    const bad = schemaProblems(raw['schema']);
    if (bad.length > 0) throw new Error(`agent step "${node.id}" has a bad schema: ${bad.join('; ')}`);
  }

  const model = attachment?.config?.['model'];
  const spec: AgentSpec = {
    harness,
    access: access as AgentAccess,
    cwd: typeof cwd === 'string' && cwd.length > 0 ? cwd : null,
    model: typeof model === 'string' && model.length > 0 ? model : null,
    ...(typeof timeoutMinutes === 'number' ? { timeoutMs: timeoutMinutes * 60_000 } : {}),
  };

  return { spec, prompt, ...(output === 'json' ? { output, schema: raw['schema'] as JsonSchema } : {}) };
}

/**
 * The `model` attachment feeding a node, or undefined.
 *
 * An attachment rather than a field on the step, because that is where
 * `makeAgent` puts it and because the graph is what a canvas renders: a model is
 * a thing wired to a node, and several nodes may share one.
 */
export function modelAttachmentOf(nodeId: NodeId, graph: Graph): GraphNode | undefined {
  const edge = graph.edges.find((e) => e.kind === 'model' && e.to === nodeId);
  if (!edge) return undefined;
  return graph.nodes.find((n) => n.id === edge.from);
}

/**
 * Build the body for one config-declared agent step.
 *
 * The signal comes from `Ctx`, so an operator interrupting this node -- or the
 * budget halting the run -- aborts the session rather than waiting it out. That
 * is the same wiring `makeAgent` does, and it is the only brake there is: there
 * is no per-node cost cap by owner ruling, so spend rides the daily budget gate.
 */
export function agentBody(node: GraphNode, graph: Graph, run: AgentRunner, env?: NodeEnv): StepBody {
  const { spec, prompt, schema } = readAgentStep(node, graph);
  const who = `agent step "${node.id}"`;
  // No `{{`, no resolver: the literal must reach the harness untouched.
  const templated = prompt.includes('{{');
  if (templated && !env) {
    throw new Error(`${who} has a template prompt but agentBody was given no env to resolve it against`);
  }

  return async (ctx: Ctx) => {
    const text = templated ? promptText(resolveTemplate(prompt, await scopeWith(ctx, env!, prompt)), who) : prompt;
    if (!schema) return run(spec, text, ctx.signal);

    let costUsd = 0;
    let turns = 0;
    let last = '';
    const json = await askForJson(async (p) => {
      const session = await run(spec, p, ctx.signal);
      costUsd += session.costUsd;
      turns += session.turns;
      last = session.text;
      return session.text;
    }, text, schema, who);
    return { text: last, costUsd, turns, json };
  };
}
