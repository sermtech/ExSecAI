/**
 * `publish` -- host an .html file or a folder (with an index.html) that this
 * automation or this run produced on the owner's local-sites hub, and return
 * `{ name, urls }`. Action `publish`.
 *
 * The urls are localhost first, then each LAN address, then Tailscale when the
 * hub reports one: `{{ <this node's id>.urls[0] }}` is the localhost one. The hub has NO
 * password, so anything published is readable by every device that can reach this
 * machine. The path must be inside the automation's folder (its run folders
 * count), never that folder itself, and a folder the hub would run as an app
 * (package.json and the like) is refused. Publishing the same name again replaces
 * the earlier site; a hub that is not running is started.
 *
 * In a preview it is captured, and returns one `.invalid` placeholder url.
 */

import { folderPath } from '../paths.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

/** A mirror of `SITE_NAME_RE` in `scripts/supervisor/automation-publish.js`. */
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export const publishNode: NodeType = {
  type: 'publish',
  kinds: ['step'],
  group: 'act',
  label: 'Publish page',
  description: 'Put a page this automation made (an .html file, or a folder with index.html) on your local-sites hub and get its addresses. The hub has no password: anyone on your network or tailnet can read it.',
  settings: {
    path: {
      kind: 'template',
      required: true,
      label: 'Page',
      description: 'An .html file or a folder inside this automation or its run folder, e.g. {{ run.folder }}/index.html.',
    },
    name: {
      kind: 'template',
      required: true,
      label: 'Site name',
      description: 'The address slug: lower case letters, digits and "-". Publishing the same name again replaces that site.',
    },
  },
  // Both are empty because the canvas asks for them.
  starter: () => ({ kind: 'step', config: { path: '', name: '' } }),
  summary: (node) => `publish ${String(node.config?.['path'])} as ${String(node.config?.['name'])}`,
  validate(node) {
    const name = node.config?.['name'];
    // A literal name is fully known now; a templated one is checked when it resolves.
    return typeof name === 'string' && name.length > 0 && !name.includes('{{') && !SLUG.test(name)
      ? [`node "${node.id}" (type publish) setting "name" ${JSON.stringify(name)} must be lower case letters, digits and "-", starting with a letter or digit`]
      : [];
  },
  actions: () => ['publish'],
  build(node, _graph, env) {
    const pathSpec = node.config?.['path'] as string;
    const nameSpec = node.config?.['name'] as string;
    const what = `publish "${node.id}"`;
    return async (ctx) => {
      const scope = await scopeWith(ctx, env, pathSpec, nameSpec);
      const name = resolveTemplate(nameSpec, scope);
      if (typeof name !== 'string' || !SLUG.test(name)) {
        throw new Error(`${what}: the site name resolved to ${JSON.stringify(name)}, which is not a slug (lower case letters, digits and "-", starting with a letter or digit)`);
      }
      const rel = folderPath(env, resolveTemplate(pathSpec, scope), what);
      return env.caps.publish({ path: rel, name });
    };
  },
};
