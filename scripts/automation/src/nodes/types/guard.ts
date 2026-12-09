/**
 * `guard` -- stop the run, by name, unless the conditions hold.
 *
 * WHY NOT AN `if` WITH AN EMPTY "false" PORT. A branch that does nothing on one
 * side lets a mis-set value (a placeholder calendar id, a missing account) turn
 * into a run that succeeds and did nothing, which reads exactly like working.
 * A guard has one way out on failure: the run fails, with a message the author
 * wrote, before anything downstream can send or write.
 *
 * It performs no action and reads no more than `if` does. The message is resolved
 * only when the guard trips, so a reference that exists only on the failing path
 * cannot break a passing run (the load-time check still verifies it points at a
 * real ancestor).
 */

import { COMBINATORS, evaluateConditions, type Combinator, type Condition } from '../conditions.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const guardNode: NodeType = {
  type: 'guard',
  kinds: ['step'],
  group: 'logic',
  label: 'Guard',
  description: 'Stop the run with a message unless the conditions hold. Use it to refuse a setting that is still a placeholder before anything is sent.',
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
      label: 'Conditions that must hold',
      description: 'Each is {left, op, right}; left and right may hold {{ references }}.',
    },
    message: {
      kind: 'template',
      required: true,
      label: 'Message when it does not hold',
      description: 'The reason the run stops, written for whoever reads the failure. May hold {{ references }}.',
    },
  },
  // The message is empty because the canvas asks for it.
  starter: () => ({
    kind: 'step',
    config: { combinator: 'and', conditions: [{ left: '{{ trigger }}', op: 'exists' }], message: '' },
  }),
  summary: (node) => `guard ${Array.isArray(node.config?.['conditions']) ? node.config['conditions'].length : 0} condition(s), ${String(node.config?.['combinator'])}`,
  validate: () => [],
  actions: () => [],
  build(node, _graph, env) {
    const combinator = node.config?.['combinator'] as Combinator;
    const conditions = node.config?.['conditions'] as Condition[];
    const messageSpec = node.config?.['message'] as string;
    return async (ctx) => {
      const scope = await scopeWith(ctx, env, conditions, messageSpec);
      if (evaluateConditions(combinator, conditions, scope)) return { passed: true };
      const message = resolveTemplate(messageSpec, scope);
      throw new Error(`guard "${node.id}" stopped the run: ${typeof message === 'string' ? message : JSON.stringify(message)}`);
    };
  },
};
