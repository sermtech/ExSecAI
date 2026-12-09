/**
 * `notify` -- one Telegram message to the owner, AT MOST ONCE PER KEY. Action `notify`.
 *
 * The key is `ctx.key(node.id)` (the trigger's identity for this node) plus either
 * the node's `key` setting or a hash of the message text. So the same event
 * cannot message twice, and a re-run of it with a changed text still would not
 * unless the author keyed on something that changed on purpose.
 *
 * The output is the `NotifyResult` untouched. A dead channel is not a failed run
 * (the capability never throws for one), so the node does not throw either;
 * `{sent: false, reason}` in the output is where it shows, and a following `if`
 * may branch on `{{ <node>.sent }}`.
 */

import { createHash } from 'node:crypto';

import { scopeWith, type NodeType } from '../node-type.ts';
import { resolveTemplate } from '../template.ts';

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

export const notifyNode: NodeType = {
  type: 'notify',
  kinds: ['step'],
  group: 'report',
  label: 'Notify me',
  description: 'Send the owner one Telegram message, at most once per key.',
  settings: {
    text: {
      kind: 'template',
      required: true,
      label: 'Message',
      description: 'The message text. May use {{ references }}.',
    },
    key: {
      kind: 'template',
      required: false,
      label: 'Once-per key',
      description: 'What makes two messages "the same". Default: the message text itself.',
    },
  },
  // The message is empty because the canvas asks for it.
  starter: () => ({ kind: 'step', config: { text: '' } }),
  summary: () => 'notify the owner',
  validate: () => [],
  actions: () => ['notify'],
  build(node, _graph, env) {
    const textSpec = node.config?.['text'] as string;
    const keySpec = node.config?.['key'] as string | undefined;
    return async (ctx) => {
      const scope = await scopeWith(ctx, env, textSpec, keySpec);
      const text = resolveTemplate(textSpec, scope);
      if (typeof text !== 'string') {
        throw new Error(`notify "${node.id}": text resolved to ${text === null ? 'null' : typeof text}, not text`);
      }
      let suffix = sha1(text);
      if (keySpec !== undefined) {
        const key = resolveTemplate(keySpec, scope);
        if ((typeof key !== 'string' && typeof key !== 'number') || String(key) === '') {
          throw new Error(`notify "${node.id}": key resolved to ${key === '' ? 'nothing' : key === null ? 'null' : typeof key}, not a usable key`);
        }
        suffix = String(key);
      }
      return env.caps.notify(`${ctx.key(node.id)}|${suffix}`, text);
    };
  },
};
