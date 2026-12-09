/**
 * `if` -- a branch on conditions. Output port 0 is "true", port 1 is "false", the
 * same numbering as n8n's If and as `portOf(boolean)` in `contracts.ts`, so the
 * ports are named on the canvas by the two required `outputs`.
 */

import { COMBINATORS, evaluateConditions, type Combinator, type Condition } from '../conditions.ts';
import { scopeWith, type NodeType } from '../node-type.ts';

export const ifNode: NodeType = {
  type: 'if',
  kinds: ['branch'],
  group: 'logic',
  label: 'If',
  description: 'Choose a path: the "true" port when the conditions hold, otherwise "false".',
  settings: {
    combinator: {
      kind: 'choice',
      required: true,
      label: 'Combine with',
      description: '"and" needs every condition to hold, "or" needs one. All conditions are evaluated either way.',
      choices: COMBINATORS,
    },
    conditions: {
      kind: 'conditions',
      required: true,
      label: 'Conditions',
      description: 'Each is {left, op, right}; left and right may hold {{ references }}.',
    },
  },
  outputs: { mode: 'fixed', fixed: ['true', 'false'] },
  starter: () => ({
    kind: 'branch',
    outputs: ['true', 'false'],
    config: { combinator: 'and', conditions: [{ left: '', op: 'exists' }] },
  }),
  summary: (node) => {
    const list = node.config?.['conditions'];
    return `if ${Array.isArray(list) ? list.length : 0} condition(s), ${String(node.config?.['combinator'])}`;
  },
  validate(node) {
    const out = node.outputs;
    return out !== undefined && out.length === 2 && out[0] === 'true' && out[1] === 'false'
      ? []
      : [`node "${node.id}" (type if) must declare outputs exactly ["true","false"], got ${JSON.stringify(out ?? null)}`];
  },
  actions: () => [],
  build(node, _graph, env) {
    const combinator = node.config?.['combinator'] as Combinator;
    const conditions = node.config?.['conditions'] as Condition[];
    return async (ctx) => evaluateConditions(combinator, conditions, await scopeWith(ctx, env, conditions));
  },
};
