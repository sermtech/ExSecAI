/**
 * `compose` -- fill in a template file. The path is itself a template
 * (`templates/{{ extract.product }}.md`), the file is read, and its CONTENT is
 * resolved against the same scope, so a product email can say `Dear {{ extract.name }}`
 * and one automation serves a folder of them. Action `file:read`; the output is the
 * rendered text.
 *
 * WHAT CANNOT BE CHECKED AT LOAD. The file is data, chosen at run time by the
 * path's own references, so the references inside it are not known until it is
 * read. A reference to a node that is missing, has not run, or is not an ancestor
 * fails THE RUN naming the reference, exactly as it would in a setting: a blank
 * never reaches the email. Put the nodes a template file reads upstream of this one.
 *
 * The path follows the `file` node's rules: relative to the automation folder, or
 * `/x/y` for a data-root file (read only, never a secret). Resolved values are
 * inserted as text and are NOT resolved again, so an email's own `{{ ... }}` cannot
 * pull anything into the message.
 */

import { readPath } from '../paths.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

export const composeNode: NodeType = {
  type: 'compose',
  kinds: ['step'],
  group: 'logic',
  label: 'Compose from template',
  description: 'Read a template file (its path may use {{ references }}, e.g. templates/{{ extract.product }}.md) and fill in the {{ references }} inside it.',
  settings: {
    template: {
      kind: 'template',
      required: true,
      label: 'Template file',
      description: 'The path of the template file, relative to this automation (or starting with "/" for a data-root file). The file\'s own {{ references }} are filled in from the nodes that ran before this one.',
    },
  },
  // The path is empty because the canvas asks for it (a file picker).
  starter: () => ({ kind: 'step', config: { template: '' } }),
  summary: (node) => `compose from ${String(node.config?.['template'])}`,
  validate: () => [],
  actions: () => ['file:read'],
  build(node, _graph, env) {
    const pathSpec = node.config?.['template'] as string;
    const what = `compose "${node.id}"`;
    return async (ctx) => {
      const resolved = resolveTemplate(pathSpec, await scopeWith(ctx, env, pathSpec));
      const target = readPath(env, resolved, what);
      let text: string;
      try {
        text = await env.caps.file.read(target);
      } catch (err) {
        throw new Error(`${what}: template file ${target} could not be read: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
      // A second pass over the CONTENT: `file "x"` references inside it need their own pre-read.
      const scope = await scopeWith(ctx, env, text);
      let out: unknown;
      try {
        out = resolveTemplate(text, scope);
      } catch (err) {
        throw new Error(`${what}: in template file ${target}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
      if (typeof out !== 'string') {
        throw new Error(`${what}: template file ${target} resolved to ${out === null ? 'null' : typeof out}, not text (a file that is one lone {{ reference }} to a value must add "| json")`);
      }
      return out;
    };
  },
};
