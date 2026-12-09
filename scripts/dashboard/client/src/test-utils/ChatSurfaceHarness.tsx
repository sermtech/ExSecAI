import { type ReactNode } from 'react';
import { vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '../contexts/ToastContext';
import { WorkspaceAgentContext, type WorkspaceAgentSocketValue } from '../components/workspace/workspace-agent-context-value';
import { WorkspaceScreenShareContext } from '../components/workspace/workspace-screen-share-context';
import { WorkspaceFolderContext, type WorkspaceFolderValue } from '../components/workspace/workspace-folder-context';
import type { ComposerScreenShare } from '../hooks/useComposerScreenShare';
import { ChatSocketContext, type ChatSocketValue } from '../contexts/chat-socket-context-value';
import { ChatTriggerProvider } from '../contexts/ChatTriggerContext';
import { ChatViewProvider } from '../contexts/ChatViewContext';
import { makeChatSocketValue, makeQueryClient, makeScreenShare, makeWorkspaceAgentValue } from './chat-surface-fixtures';

/**
 * The providers a workspace chat surface is mounted under in the real app:
 * WorkspaceAgentProvider, the share context and the folder context (all above
 * the surface switcher in WorkspaceMissionPage), plus the app-wide query client
 * and toast provider that `useModels` and `useScreenAttach` require.
 *
 * This file exports ONLY a component. The value fixtures live beside it in
 * `chat-surface-fixtures.ts` because react-refresh/only-export-components
 * forbids mixing them -- the same split as
 * `workspace-agent-context-value.ts` vs `WorkspaceAgentContext.tsx`.
 */
export interface WorkspaceHarnessProps {
  children: ReactNode;
  agent?: WorkspaceAgentSocketValue;
  share?: ComposerScreenShare | null;
  folder?: WorkspaceFolderValue;
  queryClient?: QueryClient;
}

export function WorkspaceHarness({
  children,
  agent = makeWorkspaceAgentValue(),
  share = makeScreenShare(),
  folder = { selectedDir: '', setSelectedDir: vi.fn() },
  queryClient = makeQueryClient(),
}: WorkspaceHarnessProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <WorkspaceAgentContext.Provider value={agent}>
          <WorkspaceScreenShareContext.Provider value={share}>
            <WorkspaceFolderContext.Provider value={folder}>
              {children}
            </WorkspaceFolderContext.Provider>
          </WorkspaceScreenShareContext.Provider>
        </WorkspaceAgentContext.Provider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

export interface ChatHarnessProps {
  children: ReactNode;
  socket?: ChatSocketValue;
  queryClient?: QueryClient;
}

/**
 * The main chat's providers. ChatPanel is mounted inside Layout, under
 * ChatSocketProvider (which itself sits under LocationProvider -- the ordering
 * that stopped spoken turns carrying no position). The location half is not
 * reproduced here: ChatPanel no longer reads it, precisely because that rule
 * moved into useChatSocket.sendPrompt where every caller already passes.
 *
 * A MemoryRouter is required because ChatPanel calls useLocation to decide
 * whether to suppress its FAB on a workspace route.
 */
export function ChatHarness({
  children,
  socket = makeChatSocketValue(),
  queryClient = makeQueryClient(),
}: ChatHarnessProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ChatTriggerProvider>
          <ChatSocketContext.Provider value={socket}>
            {/* ChatPanel reads the chat-window view (main vs rostered agent),
                mounted in Layout as ChatViewProvider in the real app. */}
            <ChatViewProvider>
              {children}
            </ChatViewProvider>
          </ChatSocketContext.Provider>
        </ChatTriggerProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
