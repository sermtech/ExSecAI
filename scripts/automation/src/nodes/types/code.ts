/**
 * `code` -- run one function from the shared code library (`graph/library.ts`).
 *
 * The library is where proven code lives once: a function is MOVED there out of
 * the template that proved it, and this node is how a canvas-built automation
 * reuses it without anyone writing code. `fn` picks the function; `config` holds
 * that function's own settings, each value a `{{ }}` template resolved before the
 * call (a value that is exactly one reference keeps its type).
 *
 * Its actions are the function's declared `uses`, so the plan lists them and the
 * host refuses anything undeclared. An unknown function is refused at load.
 */

import { libraryFunction, LIBRARY } from '../../graph/library.ts';
import type { Ctx } from '../../graph/contracts.ts';
import { isRecord, scopeWith, type NodeType } from '../node-type.ts';
import { resolveValue } from '../template.ts';

const functionOf = (config: Readonly<Record<string, unknown>> | undefined) => {
  const name = config?.['fn'];
  return typeof name === 'string' ? libraryFunction(name) : undefined;
};

export const codeNode: NodeType = {
  type: 'code',
  kinds: ['step'],
  group: 'logic',
  label: 'Code library function',
  description: 'Run a proven function from the shared code library (sent-mail voice samples, event start and end). Its outward actions are the function\'s declared ones.',
  settings: {
    fn: {
      kind: 'choice',
      required: true,
      label: 'Function',
      description: 'Which library function to run.',
      choices: LIBRARY.map((f) => f.name),
    },
    config: {
      kind: 'fields',
      required: false,
      label: 'Function settings',
      description: 'The chosen function\'s own settings. Each value may be text with {{ references }}.',
    },
  },
  starter: () => {
    const first = LIBRARY[0];
    if (first === undefined) throw new Error('the code library is empty, so a code node has nothing to run');
    return { kind: 'step', config: { fn: first.name, config: { ...first.starter } } };
  },
  summary: (node) => `code ${String(node.config?.['fn'] ?? '?')}`,
  validate(node) {
    const fn = functionOf(node.config);
    // An unknown name is already refused by the shared `fn` choice check.
    if (fn === undefined) return [];
    const at = `node "${node.id}" (type code) function "${fn.name}"`;
    const given = node.config?.['config'];
    const values = isRecord(given) ? given : {};
    const problems: string[] = [];
    for (const key of Object.keys(values)) {
      if (!Object.hasOwn(fn.settings, key)) {
        problems.push(`${at} has no setting "${key}" (known: ${Object.keys(fn.settings).join(', ')})`);
      }
    }
    for (const [key, spec] of Object.entries(fn.settings)) {
      if (spec.required && !Object.hasOwn(values, key)) problems.push(`${at} needs setting "${key}" (${spec.label})`);
    }
    return problems;
  },
  actions: (node) => functionOf(node.config)?.uses ?? [],
  build(node, _graph, env) {
    const fn = functionOf(node.config);
    if (fn === undefined) throw new Error(`code node "${node.id}" names no library function`);
    const fields = node.config?.['config'] ?? {};
    return async (ctx) => {
      const resolved = resolveValue(fields, await scopeWith(ctx, env, fields));
      return fn.run(ctx as unknown as Ctx, env.caps, resolved as Record<string, unknown>);
    };
  },
};
