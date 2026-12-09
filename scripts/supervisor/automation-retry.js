/**
 * Which nodes may carry `retry`: the REPEAT-SAFETY rule, decided at load.
 *
 * A retry after a timeout that actually succeeded does the thing twice, so a node
 * may retry only when every outward action it performs is safe to repeat. The rule
 * is FAIL-CLOSED: an action this file does not recognise is refused, so a
 * capability added tomorrow cannot be retried until someone decides it may be.
 *
 * ALLOWED   no action at all (pure logic); `llm:*`; `http:<host>` (GET/HEAD only,
 *           keyed on the prefix -- the HTTP node is built in a later task);
 *           `file:read`; `notify` (at most once per key already); `ask` (the server
 *           never sends a second message for a key); `state` (a cursor
 *           advances only after the whole run succeeds); a google command in
 *           `PREVIEW_READ_COMMANDS`, the one list of which commands only read; an
 *           agent step at the `read-only` tier.
 * REFUSED   every other google command, `file:write`, `http-write:*`, `table:*`,
 *           `publish`, a `full`-tier agent, and a step whose body is code in
 *           `bodies.ts` (its actions are invisible to the host).
 *
 * Called from `automation-module.js#attachConfigBodies`, where the loader already
 * refuses a body-less step, so the plan command, the bodies check and the
 * dashboard all hit it through `loadAutomation`.
 *
 * Contract: docs/plans/2026-09-29-n8n-parity-nodes.md section 1.
 */

import { AGENT_CONFIG_KEY } from '../automation/src/graph/define.ts';
import { isAgentStep, modelAttachmentOf } from '../automation/src/host/agent-body.ts';
import { nodeType } from '../automation/src/nodes/registry.ts';
import { PREVIEW_READ_COMMANDS } from './automation-preview.js';

const WHY = 'a retry after a timeout that actually succeeded would do it twice';

/** The bare capabilities that are safe to repeat. `publish` is deliberately not one. */
const SAFE_BARE = new Set(['notify', 'ask', 'state']);

/**
 * Why `action` may not be repeated, or null when it may.
 *
 * `agent:<harness>` is refused here on purpose: whether an agent step is safe
 * depends on its access tier, which an action string does not carry, so
 * `refusalFor` judges agent steps by tier and never reaches this function for them.
 *
 * @param {string} action
 * @returns {string|null}
 */
export function repeatUnsafeAction(action) {
  const colon = action.indexOf(':');
  const capability = colon < 0 ? action : action.slice(0, colon);
  const rest = colon < 0 ? '' : action.slice(colon + 1);
  const safe =
    SAFE_BARE.has(action) ||
    (capability === 'llm' && rest !== '') ||
    (capability === 'http' && rest !== '') ||
    action === 'file:read' ||
    (capability === 'google' && PREVIEW_READ_COMMANDS.has(rest));
  return safe ? null : `${action} is not safe to repeat (${WHY})`;
}

/**
 * The refusal for one node that carries `retry`, or null when it may.
 *
 * @param {object} node
 * @param {object} graph - the graph the node sits in (an agent step's harness is on its model attachment)
 * @param {string} llmBackend
 * @param {boolean} hasBodiesTsBody - whether `bodies.ts` supplies this node's body
 * @returns {string|null}
 */
function refusalFor(node, graph, llmBackend, hasBodiesTsBody) {
  const who = `node "${node.id}" cannot retry:`;
  if (node.type !== undefined) {
    // A typed node's actions come from its own type, the same source the loader
    // uses to derive `uses`, so this cannot disagree with the plan.
    for (const action of nodeType(node.type).actions(node, llmBackend)) {
      const why = repeatUnsafeAction(action);
      if (why !== null) return `${who} ${why}`;
    }
    return null;
  }
  if (isAgentStep(node)) {
    const access = node.config?.[AGENT_CONFIG_KEY]?.access;
    if (access === 'read-only') return null;
    const harness = modelAttachmentOf(node.id, graph)?.config?.harness;
    return `${who} agent:${typeof harness === 'string' ? harness : '<harness>'} at ${String(access)} access is not safe to repeat (${WHY})`;
  }
  if (hasBodiesTsBody) {
    return `${who} its code in bodies.ts performs actions the host cannot see, so it is not safe to repeat (${WHY})`;
  }
  // No typed behaviour, no agent, no code: a body-less pass-through. Nothing to repeat,
  // and the loader's own body-less refusal speaks for a step that needed one.
  return null;
}

/**
 * Every retry refusal in `graph`, nested subgraphs included, in node order.
 *
 * @param {object} graph
 * @param {{ llmBackend: string, hasBody: (id: string) => boolean }} opts
 * @returns {string[]}
 */
export function retryRefusals(graph, { llmBackend, hasBody }) {
  const out = [];
  for (const node of graph.nodes) {
    if (node.retry !== undefined) {
      const why = refusalFor(node, graph, llmBackend, hasBody(node.id));
      if (why !== null) out.push(why);
    }
    if (node.kind === 'subgraph' && node.graph) out.push(...retryRefusals(node.graph, { llmBackend, hasBody }));
  }
  return out;
}
