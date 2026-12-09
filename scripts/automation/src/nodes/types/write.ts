/**
 * `write` -- ONE model turn that produces text, or JSON checked against a schema.
 *
 * `llm.ask`, not an agent session: no tools, no filesystem. Declares
 * `llm:<backend>` and nothing else. JSON output follows `model-answer.ts`: one
 * retry quoting the problems, then the node throws.
 */

import type { JsonSchema } from '../json-answer.ts';
import { askForJson, promptText } from '../model-answer.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const writeNode: NodeType = {
  type: 'write',
  kinds: ['step'],
  group: 'think',
  label: 'Write with AI',
  description: 'Ask the model once and use its answer, as plain text or as JSON that must match a schema.',
  settings: {
    prompt: {
      kind: 'template',
      required: true,
      label: 'Prompt',
      description: 'What to ask. May hold {{ references }} to earlier nodes.',
    },
    output: {
      kind: 'choice',
      required: true,
      label: 'Answer as',
      description: '"text" returns the answer as a string; "json" returns a parsed value that matches the schema.',
      choices: ['text', 'json'],
    },
    schema: {
      kind: 'json-schema',
      required: false,
      label: 'JSON schema',
      description: 'Required when the answer is json; the shape the answer must have.',
    },
    model: {
      kind: 'text',
      required: false,
      label: 'Model',
      description: 'provider/id. Leave out for the app default.',
    },
  },
  // The prompt is empty because the canvas asks for it.
  starter: () => ({ kind: 'step', config: { prompt: '', output: 'text' } }),
  summary: (node) => `write ${String(node.config?.['output'])}`,
  validate(node) {
    const config = node.config ?? {};
    const at = `node "${node.id}" (type write)`;
    const out: string[] = [];
    const json = config['output'] === 'json';
    if (json && !Object.hasOwn(config, 'schema')) out.push(`${at} needs a "schema" when output is json`);
    if (!json && Object.hasOwn(config, 'schema')) out.push(`${at} has a "schema" but output is not json; the schema would check nothing`);
    if (typeof config['model'] === 'string' && config['model'].trim() === '') {
      out.push(`${at} has an empty "model"; leave it out for the app default`);
    }
    return out;
  },
  actions: (_node, llmBackend) => [`llm:${llmBackend}`],
  build(node, _graph, env) {
    const config = node.config ?? {};
    const prompt = config['prompt'] as string;
    const json = config['output'] === 'json';
    const schema = config['schema'] as JsonSchema | undefined;
    const model = config['model'];
    const opts = typeof model === 'string' ? { model } : {};
    const who = `write "${node.id}"`;
    return async (ctx) => {
      const text = promptText(resolveTemplate(prompt, await scopeWith(ctx, env, prompt)), who);
      if (!json) return env.caps.llm.ask(text, opts);
      return askForJson((p) => env.caps.llm.ask(p, opts), text, schema as JsonSchema, who);
    };
  },
};
