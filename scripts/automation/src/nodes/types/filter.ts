/**
 * `filter` -- keep the elements of a list that satisfy conditions. Inside the
 * conditions `item` is the element under test (that is what `itemSettings`
 * tells the loader). The output is the kept list, which may be empty.
 */

import { COMBINATORS, evaluateConditions, type Combinator, type Condition } from '../conditions.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const filterNode: NodeType = {
  type: 'filter',
  kinds: ['step'],
  group: 'logic',
  label: 'Filter',
  description: 'Keep only the list items that match the conditions. Write {{ item.field }} to test an item.',
  settings: {
    list: {
      kind: 'template',
      required: true,
      label: 'List',
      description: 'A reference to the list to filter, e.g. {{ read-members.rows }}.',
    },
    combinator: {
      kind: 'choice',
      required: true,
      label: 'Combine with',
      description: '"and" needs every condition to hold for an item, "or" needs one.',
      choices: COMBINATORS,
    },
    conditions: {
      kind: 'conditions',
      required: true,
      label: 'Conditions',
      description: 'Each is {left, op, right}; {{ item }} is the element being tested.',
    },
  },
  itemSettings: ['conditions'],
  starter: () => ({
    kind: 'step',
    config: { list: '{{ trigger }}', combinator: 'and', conditions: [{ left: '{{ item }}', op: 'exists' }] },
  }),
  summary: (node) => `filter ${String(node.config?.['list'])}`,
  validate: () => [],
  actions: () => [],
  build(node, _graph, env) {
    const list = node.config?.['list'] as string;
    const combinator = node.config?.['combinator'] as Combinator;
    const conditions = node.config?.['conditions'] as Condition[];
    return async (ctx) => {
      const scope = await scopeWith(ctx, env, list, conditions);
      const items = resolveTemplate(list, scope);
      if (!Array.isArray(items)) {
        throw new Error(`filter "${node.id}": list ${JSON.stringify(list)} resolved to ${items === null ? 'null' : typeof items}, not a list`);
      }
      return items.filter((item) => evaluateConditions(combinator, conditions, { ...scope, item }));
    };
  },
};
