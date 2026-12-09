/**
 * `decide` -- a branch where the MODEL picks the port.
 *
 * The node's `outputs` ARE the choices, so the ports named on the canvas and the
 * answers the model may give are one list. `llm.choose` returns a member of it or
 * throws (one retry inside the capability), and this node never turns a failure
 * into a port: a guessed port takes a branch nobody chose. The recorded output
 * is `{ choice, why }` via the branch object form.
 */

import { promptText } from '../model-answer.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const decideNode: NodeType = {
  type: 'decide',
  kinds: ['branch'],
  group: 'think',
  label: 'Decide with AI',
  description: 'Let the model choose one of this node\'s outputs. The choice and its reason are recorded.',
  settings: {
    prompt: {
      kind: 'template',
      required: true,
      label: 'Question',
      description: 'What to decide. May hold {{ references }}; the choices are added for the model.',
    },
    model: {
      kind: 'text',
      required: false,
      label: 'Model',
      description: 'provider/id. Leave out for the app default.',
    },
  },
  outputs: { mode: 'choices' },
  // The question is empty because the canvas asks for it; the choices are the author's to rename.
  starter: () => ({ kind: 'branch', outputs: ['yes', 'no'], config: { prompt: '' } }),
  summary: (node) => `decide among ${(node.outputs ?? []).join(' / ')}`,
  validate(node) {
    const at = `node "${node.id}" (type decide)`;
    const out = node.outputs;
    if (!Array.isArray(out) || out.length < 2) {
      return [`${at} must declare at least two outputs (the choices), got ${JSON.stringify(out ?? null)}`];
    }
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const o of out) {
      if (typeof o !== 'string' || o.trim() === '') {
        problems.push(`${at} has an empty output name; every choice needs text`);
        continue;
      }
      const key = o.trim().toLowerCase();
      if (seen.has(key)) problems.push(`${at} has the output "${o}" twice (case and spacing ignored); the model could never pick both`);
      seen.add(key);
    }
    const model = node.config?.['model'];
    if (typeof model === 'string' && model.trim() === '') problems.push(`${at} has an empty "model"; leave it out for the app default`);
    return problems;
  },
  actions: (_node, llmBackend) => [`llm:${llmBackend}`],
  build(node, _graph, env) {
    const prompt = node.config?.['prompt'] as string;
    const choices = [...(node.outputs ?? [])];
    const model = node.config?.['model'];
    const opts = typeof model === 'string' ? { model } : {};
    const who = `decide "${node.id}"`;
    return async (ctx) => {
      const text = promptText(resolveTemplate(prompt, await scopeWith(ctx, env, prompt)), who);
      const { choice, why } = await env.caps.llm.choose(text, choices, opts);
      const port = choices.indexOf(choice);
      if (port === -1) throw new Error(`${who}: the model capability returned "${choice}", which is not one of [${choices.join(', ')}]`);
      return { port, output: { choice, why } };
    };
  },
};
