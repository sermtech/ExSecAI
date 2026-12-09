import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useWorkspaceAgentSocket } from '../../hooks/useWorkspaceAgentSocket';
import { useToast } from '../../hooks/useToast';
import { resolveWorkspaceChat } from '../../lib/workspace-chat';
import { WorkspaceAgentContext } from './workspace-agent-context-value';
import { WorkspaceScreenShareContext } from './workspace-screen-share-context';
import { useComposerScreenShare } from '../../hooks/useComposerScreenShare';

/**
 * Shares ONE `useWorkspaceAgentSocket` instance across every surface that
 * needs the live workspace agent (AgentLane today; the Space chat dock next).
 * The server-side agent session is already a singleton per workspace, but the
 * client-side WebSocket was previously created per-call-site -- switching
 * surfaces (Agent <-> Space) would tear one socket down and spin up another,
 * killing in-flight streaming. Mounting the provider ABOVE the surface
 * switcher in WorkspaceMissionPage keeps the socket alive across switches.
 *
 * THE PROVIDER OWNS WHICH CHAT IS ON SCREEN (2026-10-15). The socket is BOUND
 * to that chat, so every prompt goes to exactly the chat the lane shows.
 * `openChat` re-binds it -- a new socket -- instead of asking the server to
 * move a shared "viewed chat", which is what let two quick switches leave the
 * server on one chat while the lane showed another. On entry the chat is the
 * workspace's default (lib/workspace-chat.ts); a chat made from this one
 * (new chat, a fork, a backend switch on a used chat) becomes the chat on
 * screen, and deleting it falls back to the default again.
 *
 * The consumer hook (`useWorkspaceAgent`) lives at `hooks/useWorkspaceAgent.ts`
 * and the raw context object at `./workspace-agent-context-value.ts`, so this
 * file exports only the Provider component (react-refresh/only-export-components).
 */
export function WorkspaceAgentProvider({
  workspaceId,
  children,
}: {
  workspaceId: string | null;
  children: ReactNode;
}) {
  const { showToast } = useToast();
  // The chat on screen, tagged with its workspace: a pair left over from the
  // previous workspace never binds a socket to the new one.
  const [active, setActive] = useState<{ workspaceId: string; chatId: string } | null>(null);
  const chatId = active && active.workspaceId === workspaceId ? active.chatId : null;
  // Bumped to resolve the default chat again (entry, and after this chat is deleted).
  const [resolveTick, setResolveTick] = useState(0);

  useEffect(() => {
    if (!workspaceId || chatId) return;
    let cancelled = false;
    resolveWorkspaceChat(workspaceId).then(
      (id) => { if (!cancelled) setActive({ workspaceId, chatId: id }); },
      (err: unknown) => {
        if (cancelled) return;
        showToast('error', `Could not open a chat: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
    return () => { cancelled = true; };
  }, [workspaceId, chatId, resolveTick, showToast]);

  const openChat = useCallback((id: string) => {
    if (workspaceId) setActive({ workspaceId, chatId: id });
  }, [workspaceId]);
  const onChatDeleted = useCallback(() => {
    setActive(null);
    setResolveTick((n) => n + 1);
  }, []);

  const socket = useWorkspaceAgentSocket(workspaceId, {
    chatId,
    onChatCreated: openChat,
    onChatDeleted,
  });
  const value = useMemo(() => ({ ...socket, openChat }), [socket, openChat]);
  // Mounted here, above the surface switcher, so a share survives Agent <->
  // Threads <-> Terminal and ends with the workspace route (useScreenShare
  // stops every track in its unmount cleanup).
  const screenShare = useComposerScreenShare();

  return (
    <WorkspaceAgentContext.Provider value={value}>
      <WorkspaceScreenShareContext.Provider value={screenShare}>
        {children}
      </WorkspaceScreenShareContext.Provider>
    </WorkspaceAgentContext.Provider>
  );
}
