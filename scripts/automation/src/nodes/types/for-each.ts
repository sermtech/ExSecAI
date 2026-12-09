/**
 * `for-each` -- run the nodes on its "each" port once per list element, then
 * continue from its "done" port.
 *
 * The executor's loop numbering is fixed (`execute.ts`: port 0 done, port 1 each
 * item, and a body returns to the loop by an edge back into it), so the two
 * `outputs` names are required rather than optional: they are how the canvas
 * labels the ports, and a graph that names them differently would draw the
 * body on the wrong one.
 */

import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const forEachNode: NodeType = {
  type: 'for-each',
  kinds: ['loop'],
  group: 'logic',
  label: 'For each',
  description: 'Run the connected nodes once for every item of a list; then continue from "done".',
  settings: {
    list: {
      kind: 'template',
      required: true,
      label: 'List',
      description: 'A reference to the list to walk, e.g. {{ trigger.mails }}. Inside the loop, {{ item }} is the current element.',
    },
  },
  outputs: { mode: 'fixed', fixed: ['done', 'each'] },
  starter: () => ({ kind: 'loop', outputs: ['done', 'each'], config: { list: '{{ trigger }}' } }),
  summary: (node) => `for-each over ${String(node.config?.['list'])}`,
  validate(node) {
    const out = node.outputs;
    return out !== undefined && out.length === 2 && out[0] === 'done' && out[1] === 'each'
      ? []
      : [`node "${node.id}" (type for-each) must declare outputs exactly ["done","each"] (port 0 continues after the loop, port 1 runs per item), got ${JSON.stringify(out ?? null)}`];
  },
  actions: () => [],
  build(node, _graph, env) {
    const list = node.config?.['list'] as string;
    return async function* (ctx) {
      const items = resolveTemplate(list, await scopeWith(ctx, env, list));
      if (!Array.isArray(items)) {
        throw new Error(`for-each "${node.id}": list ${JSON.stringify(list)} resolved to ${items === null ? 'null' : typeof items}, not a list`);
      }
      yield* items;
    };
  },
};
