import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useChatTrigger } from './useChatTrigger';
import { usePrompts, useMarkPromptUsed } from './usePrompts';
import { useRunPrompt } from './useRunPrompt';
import { useToast } from './useToast';
import { showChatNotice } from '../lib/chat-notice';
import { runTask } from '../lib/api/tasks';
import { isInAppRoute } from '../lib/favorites-model';
import type { Favorite } from '../lib/types/favorite';

/**
 * Smart per-type launch for a favorite:
 * - prompt: resolve it from the prompts list and run it in chat (useRunPrompt).
 *   A prompt with {{variables}} is NEVER auto-sent unfilled: these surfaces have
 *   no form to ask with, so its text goes into the composer to edit (Ctrl+K
 *   asks for the values itself before it gets here). If the prompt id is gone,
 *   toast an error (fail loud).
 * - task: fire it via the run endpoint, toast the result.
 * - file: navigate to the Files viewer with the path query param.
 * - page: navigate to the in-app route it names. A ref that would resolve to
 *   another origin is refused: react-router falls back to location.assign for
 *   a cross-origin path, so navigate() alone would leave the app.
 * - url: open the external address in a new tab, with no opener.
 */
export function useLaunchFavorite() {
  const navigate = useNavigate();
  const { triggerChat } = useChatTrigger();
  const { data: prompts } = usePrompts();
  const markUsed = useMarkPromptUsed();
  const runPrompt = useRunPrompt();
  const { showToast } = useToast();

  return useCallback(
    (fav: Favorite) => {
      if (fav.type === 'prompt') {
        const prompt = (prompts || []).find((p) => p.id === fav.ref);
        if (!prompt) {
          showToast('error', `Prompt not found: ${fav.label}`);
          return;
        }
        if (prompt.variables.length > 0) {
          triggerChat(prompt.text, { append: true });
          markUsed.mutate(prompt.id);
          showChatNotice('info', `Fill in ${prompt.variables.join(', ')}, then send`);
          return;
        }
        runPrompt(prompt);
        return;
      }
      if (fav.type === 'task') {
        runTask(fav.ref)
          .then((r) => showToast('success', r.message || `Fired ${fav.label}`))
          .catch((err) => showToast('error', `Run ${fav.label} failed: ${(err as Error).message}`));
        return;
      }
      if (fav.type === 'page') {
        if (!isInAppRoute(fav.ref)) {
          showToast('error', `Not an in-app page: ${fav.label}`);
          return;
        }
        navigate(fav.ref);
        return;
      }
      if (fav.type === 'url') {
        window.open(fav.ref, '_blank', 'noopener,noreferrer');
        return;
      }
      navigate(`/files?path=${encodeURIComponent(fav.ref)}`);
    },
    [navigate, triggerChat, prompts, markUsed, runPrompt, showToast],
  );
}
