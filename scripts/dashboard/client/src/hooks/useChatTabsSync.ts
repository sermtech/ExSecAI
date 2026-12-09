import { useEffect, useRef, useState, type Dispatch } from 'react';
import { useSettings } from './useSettings';
import { updateSettings } from '../lib/api';
import type { SettingsConfig } from '../lib/types';
import type { ChatProject } from '../lib/api/chat-projects';
import { toSavedTabs, type ChatTabsAction, type ChatTabsState } from '../components/chat/chat-tabs';

export interface UseChatTabsSyncOptions {
  /** ChatPanel's tab state (components/chat/chat-tabs.ts). */
  state: ChatTabsState;
  dispatch: Dispatch<ChatTabsAction>;
  /** The chat-projects list, or null until it has loaded -- a list that has
   *  not loaded says nothing about which chats exist. */
  projects: readonly ChatProject[] | null;
}

/**
 * Remembers the chat panel's open AGENT tabs (and a terminal in the split) SERVER-side, as ONE set shared by
 * every device and browser (settings key `chat_tabs`) -- never localStorage,
 * since this app answers on four origins (root AGENTS.md). Same
 * fetch / adopt-once / write pattern as `useChatPanes` and `useChatNavView`:
 *
 *  - ADOPT once the settings have loaded (a fresh root with no `chat_tabs`
 *    adopts "nothing saved"). Never written before that: a fresh window would
 *    otherwise save just [main] over the shared set.
 *  - WRITE the saved shape (`toSavedTabs`) whenever it changes -- open, close,
 *    activate. Switching to the terminal and back changes nothing saved, so it
 *    writes nothing. Last writer wins across open windows; there is no live
 *    sync between them (deliberate, owner's choice).
 *  - PRUNE restored tabs whose chat no longer exists, once the list has
 *    loaded (rule: chat-tabs.ts#isGoneTab); the write above persists that.
 */
export function useChatTabsSync({ state, dispatch, projects }: UseChatTabsSyncOptions): void {
  const { data: settings } = useSettings();
  const serverTabs = settings?.chat_tabs;

  // State, not a ref: the adopt dispatch and this flag land in the SAME render,
  // so the write effect below never sees "adopted" with the pre-adoption tabs.
  const [adopted, setAdopted] = useState(false);
  const lastWritten = useRef<string | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (adopted || !settings) return;
    const saved = serverTabs ?? { tabs: [], activeKey: 'main' };
    lastWritten.current = JSON.stringify(saved);
    dispatch({ type: 'adopt', saved });
    setAdopted(true);
  }, [adopted, settings, serverTabs, dispatch]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const savedJson = JSON.stringify(toSavedTabs(state));
  useEffect(() => {
    if (!adopted || savedJson === lastWritten.current) return;
    lastWritten.current = savedJson;
    void updateSettings({ chat_tabs: JSON.parse(savedJson) } as Partial<SettingsConfig>);
  }, [adopted, savedJson]);

  useEffect(() => {
    if (!projects) return;
    dispatch({ type: 'prune', projects });
  }, [projects, state.tabs, dispatch]);
}
