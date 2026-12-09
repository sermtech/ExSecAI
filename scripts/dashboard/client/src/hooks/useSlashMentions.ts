import { useMemo } from 'react';
import { useAgents } from './useAgents';
import { useSkills } from './useSkills';
import { usePrompts } from './usePrompts';
import {
  COMMANDS,
  MENTION_TYPES,
  COMMAND_NAMES,
  MENTION_TYPE_NAMES,
  parse,
} from '../lib/slash-mentions';
import type { DropdownItem, EntityData } from '../lib/slash-mentions';

/**
 * @param files Optional `@file:` candidates (path + name). Empty for the global
 *   chat; the workspace Agent composer passes its file list so `@file:` resolves.
 */
export function useSlashMentions(
  input: string,
  cursor: number,
  opts?: { files?: Array<{ path: string; name: string }> },
) {
  const { data: agents } = useAgents();
  const { data: skills } = useSkills();
  const { data: prompts } = usePrompts();
  const files = opts?.files;

  const entityData: EntityData = useMemo(() => ({
    agents: (agents || []).map((a) => ({ name: a.name, role: a.role || '' })),
    skills: (skills || []).map((s) => ({ name: s.name, instructions: s.instructions || '' })),
    prompts: (prompts || []).map((p) => ({ id: p.id, title: p.title, text: p.text || '' })),
    files: (files || []).map((f) => ({ path: f.path, name: f.name })),
  }), [agents, skills, prompts, files]);

  const parseResult = useMemo(
    () => parse(input, cursor, COMMAND_NAMES, MENTION_TYPE_NAMES),
    [input, cursor],
  );

  const items: DropdownItem[] = useMemo(() => {
    const pr = parseResult;
    if (!pr.active) return [];

    if (pr.trigger === '/') {
      if (pr.resolvedCommand && pr.argFragment !== null) {
        const cmd = COMMANDS.find((c) => c.name === pr.resolvedCommand);
        if (!cmd?.getArgs) return [];
        const allItems = cmd.getArgs(entityData);
        const frag = pr.argFragment.toLowerCase();
        return frag
          ? allItems.filter((i) => i.label.toLowerCase().includes(frag))
          : allItems;
      }
      const frag = pr.fragment.toLowerCase();
      return COMMANDS
        .filter((c) => c.name.startsWith(frag))
        .map((c) => ({
          id: `cmd-${c.name}`,
          label: `/${c.name}`,
          description: c.description,
          icon: c.icon,
          group: 'Commands',
          action: c.getArgs
            ? { type: 'needs_arg' as const, commandName: c.name }
            : c.action!,
        }));
    }

    if (pr.trigger === '@') {
      if (pr.resolvedMentionType) {
        const mt = MENTION_TYPES.find((m) => m.prefix === pr.resolvedMentionType);
        if (!mt) return [];
        const allItems = mt.getItems(entityData);
        const frag = (pr.mentionValueFragment || '').toLowerCase();
        return frag
          ? allItems.filter((i) => i.label.toLowerCase().includes(frag))
          : allItems;
      }
      const frag = pr.fragment.toLowerCase();
      return MENTION_TYPES
        .filter((m) => m.prefix.startsWith(frag))
        .map((m) => ({
          id: `mt-${m.prefix}`,
          label: `@${m.prefix}:`,
          description: m.description,
          icon: m.icon,
          group: 'Mentions',
          action: { type: 'insert_token' as const, token: `@${m.prefix}:` },
        }));
    }

    return [];
  }, [parseResult, entityData]);

  return { parseResult, items };
}
