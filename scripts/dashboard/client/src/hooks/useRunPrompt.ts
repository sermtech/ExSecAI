import { useCallback } from 'react';
import { useChatTrigger } from './useChatTrigger';
import { useMarkPromptUsed } from './usePrompts';
import { usePromptRunTarget } from './useSettings';
import { useToast } from './useToast';
import { showChatNotice } from '../lib/chat-notice';
import { fillPromptVariables } from '../lib/prompt-template';
import { planPromptRun, targetLabel, type PromptRunTarget } from '../lib/prompt-run-target';
import type { Prompt } from '../lib/types';

/**
 * Run a saved prompt in chat (auto-sent), stamp it used, and say where it went
 * -- the one launch the Prompts page, Ctrl+K and pinned favorites share. Pass
 * `values` for a prompt with {{variables}}; asking for them is the caller's
 * job, because only the caller has somewhere to show a form.
 *
 * `target` picks the chat (lib/prompt-run-target.ts); omitted, it is the one
 * remembered in the `prompt_run_target` setting. A plan the panel cannot carry
 * out ('current' while a terminal is on screen) is refused here, before
 * anything is sent or marked used.
 */
export function useRunPrompt() {
  const { triggerChat, destination } = useChatTrigger();
  const { target: remembered } = usePromptRunTarget();
  const markUsed = useMarkPromptUsed();
  const { showToast } = useToast();
  return useCallback(
    (prompt: Prompt, values?: Record<string, string>, target: PromptRunTarget = remembered) => {
      if (!destination) {
        showToast('error', 'The chat panel has not loaded yet -- prompt not sent.');
        return;
      }
      const plan = planPromptRun(target, destination, prompt.workspace);
      if (plan.kind === 'refuse') {
        // A toast: this path opens no chat, so a line in a closed panel goes unseen.
        showToast('error', plan.reason);
        return;
      }
      triggerChat(values ? fillPromptVariables(prompt.text, values) : prompt.text, { autoSend: true, target, workspace: prompt.workspace });
      markUsed.mutate(prompt.id);
      // On the chat's notice line: a sent run opens the chat, and a toast
      // covered its header on a phone (lib/chat-notice). The two refusals above
      // stay toasts: they open nothing.
      showChatNotice('success', `Sent to ${targetLabel(target, destination, prompt.workspace)}`);
    },
    [triggerChat, destination, remembered, markUsed, showToast],
  );
}
