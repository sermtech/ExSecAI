/**
 * Where a saved prompt's Run goes. Pure, so the rule the Prompts page labels
 * its button with and the rule ChatPanel delivers by are ONE function: a label
 * computed by a second copy is how "Run in X" and "sent to Y" start disagreeing.
 *
 * The values mirror the server's `prompt_run_target` enum
 * (routes/system/settings.js); `test/settings-prompt-run-target.test.js` pins them.
 */

import type { Harness } from '../components/chat/nav/types';

export type PromptRunTarget = 'current' | 'general' | 'new';

export type ChatHarnessName = Exclude<Harness, 'terminal'>;

/**
 * The chat panel's ACTIVE tab, as ChatPanel publishes it. `harness` is what a
 * new chat started from here would run on: the tab's own for an agent chat,
 * the main chat's backend otherwise.
 */
export type ChatDestination =
  | { kind: 'main'; projectName: 'General'; label: string; harness: ChatHarnessName }
  | { kind: 'agent'; workspaceId: string; chatId: string; projectName: string; label: string; harness: ChatHarnessName }
  | { kind: 'terminal'; projectId: string; projectName: string; label: string; harness: ChatHarnessName };

export type PromptRunPlan =
  | { kind: 'send-main' }
  | { kind: 'new-main' }
  | { kind: 'send-agent'; workspaceId: string; chatId: string }
  | { kind: 'new-agent'; workspaceId: string; harness: ChatHarnessName }
  | { kind: 'refuse'; reason: string };

const GENERAL = 'general';

export function planPromptRun(target: PromptRunTarget, dest: ChatDestination, promptWorkspace?: string): PromptRunPlan {
  // A prompt bound to a project runs in that project: into the open chat when
  // that chat is already there, otherwise in a new chat there.
  if (promptWorkspace) {
    if (target === 'current' && dest.kind === 'agent' && dest.workspaceId === promptWorkspace) {
      return { kind: 'send-agent', workspaceId: dest.workspaceId, chatId: dest.chatId };
    }
    return { kind: 'new-agent', workspaceId: promptWorkspace, harness: dest.harness };
  }
  if (target === 'general') return { kind: 'send-main' };
  if (target === 'current') {
    if (dest.kind === 'main') return { kind: 'send-main' };
    if (dest.kind === 'agent') return { kind: 'send-agent', workspaceId: dest.workspaceId, chatId: dest.chatId };
    return { kind: 'refuse', reason: 'The chat panel is showing a terminal, not a chat. Pick a chat tab, or run in General or a new chat.' };
  }
  const projectId = dest.kind === 'main' ? GENERAL : dest.kind === 'agent' ? dest.workspaceId : dest.projectId;
  if (projectId === GENERAL) return { kind: 'new-main' };
  return { kind: 'new-agent', workspaceId: projectId, harness: dest.harness };
}

/** What a click would reach, for the button's tooltip, the menu and the toast. */
export function targetLabel(target: PromptRunTarget, dest: ChatDestination, promptWorkspace?: string, promptWorkspaceName?: string): string {
  if (promptWorkspace) {
    return target === 'current' && dest.kind === 'agent' && dest.workspaceId === promptWorkspace
      ? dest.label
      : `New chat in ${promptWorkspaceName ?? promptWorkspace}`;
  }
  if (target === 'general') return 'General';
  if (target === 'current') return dest.label;
  return `New chat in ${dest.projectName}`;
}
