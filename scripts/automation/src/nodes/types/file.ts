/**
 * `file` -- read, write or list under THIS automation's folder or THIS run's
 * folder. Action `file:read` (read, list) or `file:write` (write), so an approver
 * can grant looking without granting rewriting.
 *
 * A write may not land on the automation's own wiring or code (`graph.json`,
 * `layout.json`, any `.ts`): a node that can rewrite the graph that runs it
 * changes what it is allowed to do after the plan was approved, and `uses` would
 * describe a graph that no longer exists.
 */

import path from 'node:path';

import { folderPath, isDataRootPath, readPath } from '../paths.ts';
import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

const OPS = ['read', 'write', 'list'] as const;
type Op = (typeof OPS)[number];

const isProtected = (rel: string): boolean => {
  const base = path.posix.basename(rel).toLowerCase();
  return base === 'graph.json' || base === 'layout.json' || base.endsWith('.ts');
};

export const fileNode: NodeType = {
  type: 'file',
  kinds: ['step'],
  group: 'read',
  label: 'File',
  description: 'Read a file, write a file, or list a folder. Paths are inside this automation ({{ run.folder }} for this run\'s folder).',
  settings: {
    op: {
      kind: 'choice',
      required: true,
      label: 'Operation',
      description: 'read returns the text, write saves the content, list returns the file names.',
      choices: OPS,
    },
    path: {
      kind: 'template',
      required: true,
      label: 'Path',
      description: 'Relative to the automation folder, or {{ run.folder }}/name for this run\'s folder. To read or list (never write) shared data, start with "/" for the data root, e.g. /MEMORY/voice/email-voice.md.',
    },
    content: {
      kind: 'template',
      required: false,
      label: 'Content',
      description: 'The text to write (write only). Use {{ x | json }} to write a value as JSON.',
    },
  },
  // The path is empty because the canvas asks for it (a file picker).
  starter: () => ({ kind: 'step', config: { op: 'read', path: '' } }),
  summary: (node) => `file ${String(node.config?.['op'])} ${String(node.config?.['path'])}`,
  validate(node) {
    const problems: string[] = [];
    const at = `node "${node.id}" (type file)`;
    const op = node.config?.['op'];
    const hasContent = Object.hasOwn(node.config ?? {}, 'content');
    if (op === 'write' && !hasContent) problems.push(`${at} setting "content" is required when op is write`);
    if (op !== 'write' && hasContent) problems.push(`${at} setting "content" only applies to op write`);
    const p = node.config?.['path'];
    // A literal path is fully known now; a templated one is checked when it resolves.
    if (op === 'write' && typeof p === 'string' && isDataRootPath(p)) {
      problems.push(`${at} may not write ${JSON.stringify(p)}: a path starting with "/" is a data-root path, which is read-only`);
    }
    if (op === 'write' && typeof p === 'string' && !p.includes('{{') && isProtected(p)) {
      problems.push(`${at} may not write ${JSON.stringify(p)}: an automation's graph and code are not its to rewrite`);
    }
    return problems;
  },
  actions: (node) => [node.config?.['op'] === 'write' ? 'file:write' : 'file:read'],
  build(node, _graph, env) {
    const op = node.config?.['op'] as Op;
    const pathSpec = node.config?.['path'] as string;
    const contentSpec = node.config?.['content'] as string | undefined;
    const what = `file "${node.id}" (${op})`;

    return async (ctx) => {
      const scope = await scopeWith(ctx, env, pathSpec, contentSpec);
      const resolved = resolveTemplate(pathSpec, scope);
      // read and list may name the data root ("/MEMORY/..."); a write may not.
      if (op === 'read') return env.caps.file.read(readPath(env, resolved, what));
      if (op === 'list') return env.caps.file.list(readPath(env, resolved, what));
      const rel = folderPath(env, resolved, what);

      if (isProtected(rel)) throw new Error(`${what}: refuses to write ${JSON.stringify(rel)} -- an automation's graph and code are not its to rewrite`);
      const content = resolveTemplate(contentSpec as string, scope);
      if (typeof content !== 'string') {
        throw new Error(`${what}: content resolved to ${content === null ? 'null' : typeof content}, not text (add "| json" to save a value as JSON)`);
      }
      await env.caps.file.write(rel, content);
      return { path: rel, bytes: Buffer.byteLength(content, 'utf8') };
    };
  },
};
