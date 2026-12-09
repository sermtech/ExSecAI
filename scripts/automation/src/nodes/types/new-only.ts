/**
 * `new-only` -- pass on only the list elements this node has not passed before.
 * Action `state`.
 *
 * The keys it has seen live in state under `newOnly.<nodeId>`. They are recorded
 * through `env.onRunSuccess`, NOT while the node runs: a run that fails later must
 * re-offer the same elements, and a preview must never consume them (the host
 * never runs the callbacks of a preview). The cost is that inside ONE run a node
 * that executes twice (in a loop) sees the same "seen" set both times.
 *
 * Duplicate keys inside one list keep the first element. The seen set is capped
 * (newest kept); a key that ages out is offered again if it ever returns, which is
 * the cap's price and the reason it is large.
 */

import { isRecord, scopeWith, type NodeType } from '../node-type.ts';
import { readSlot, withSlot } from '../state-slot.ts';
import { resolveTemplate } from '../template.ts';

export const SEEN_CAP = 2000;

export const newOnlyNode: NodeType = {
  type: 'new-only',
  kinds: ['step'],
  group: 'logic',
  label: 'Only new items',
  description: 'Keep only the list items not seen in an earlier run. Write {{ item.id }} to say what identifies an item.',
  settings: {
    list: {
      kind: 'template',
      required: true,
      label: 'List',
      description: 'A reference to the list, e.g. {{ read-mail.messages }}.',
    },
    key: {
      kind: 'template',
      required: true,
      label: 'Identity of an item',
      description: 'What makes two items the same, e.g. {{ item.id }}. Must resolve to text or a number.',
    },
  },
  itemSettings: ['key'],
  starter: () => ({ kind: 'step', config: { list: '{{ trigger }}', key: '{{ item }}' } }),
  summary: (node) => `new-only ${String(node.config?.['list'])} by ${String(node.config?.['key'])}`,
  validate: () => [],
  actions: () => ['state'],
  build(node, _graph, env) {
    const listSpec = node.config?.['list'] as string;
    const keySpec = node.config?.['key'] as string;
    return async (ctx) => {
      const scope = await scopeWith(ctx, env, listSpec, keySpec);
      const items = resolveTemplate(listSpec, scope);
      if (!Array.isArray(items)) {
        throw new Error(`new-only "${node.id}": list ${JSON.stringify(listSpec)} resolved to ${items === null ? 'null' : typeof items}, not a list`);
      }
      const seen = new Set(readSlot(await env.updateState(() => undefined), 'newOnly', node.id) as string[]);

      const fresh: unknown[] = [];
      const freshKeys: string[] = [];
      const inList = new Set<string>();
      for (const item of items) {
        const raw = resolveTemplate(keySpec, { ...scope, item });
        if ((typeof raw !== 'string' && typeof raw !== 'number') || String(raw) === '') {
          throw new Error(`new-only "${node.id}": key ${JSON.stringify(keySpec)} resolved to ${raw === '' ? 'nothing' : isRecord(raw) ? 'an object' : raw === null ? 'null' : typeof raw} for an item; it must be text or a number`);
        }
        const key = String(raw);
        if (inList.has(key)) continue;
        inList.add(key);
        if (seen.has(key)) continue;
        fresh.push(item);
        freshKeys.push(key);
      }

      if (freshKeys.length > 0) {
        env.onRunSuccess(async () => {
          await env.updateState((s) => {
            const known = readSlot(s, 'newOnly', node.id) as string[];
            const have = new Set(known);
            return withSlot(s, 'newOnly', node.id, [...known, ...freshKeys.filter((k) => !have.has(k))], SEEN_CAP);
          });
        });
      }
      return fresh;
    };
  },
};
