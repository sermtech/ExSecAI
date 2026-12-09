/**
 * `set` -- build an object from named, templated fields (n8n's Set node).
 *
 * The plain way to give later nodes a tidy value: `{{ mail.subject }}` becomes
 * `{{ prepared.title }}`. Declares no action; it only reshapes what is in scope.
 */

import { resolveValue } from '../template.ts';
import { scopeWith, type NodeType } from '../node-type.ts';

export const setNode: NodeType = {
  type: 'set',
  kinds: ['step'],
  group: 'logic',
  label: 'Set fields',
  description: 'Build an object from named fields. Each value may be text with {{ references }} to earlier nodes.',
  settings: {
    fields: {
      kind: 'fields',
      required: true,
      label: 'Fields',
      description: 'Name -> value. A value that is exactly one {{ reference }} keeps its type (a list stays a list).',
    },
  },
  starter: () => ({ kind: 'step', config: { fields: { value: '{{ trigger }}' } } }),
  summary: (node) => `set ${Object.keys((node.config?.['fields'] as Record<string, unknown>) ?? {}).join(', ')}`,
  validate: () => [],
  actions: () => [],
  build(node, _graph, env) {
    const fields = node.config?.['fields'];
    return async (ctx) => resolveValue(fields, await scopeWith(ctx, env, fields));
  },
};
