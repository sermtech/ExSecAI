import { useMemo, type ReactNode } from 'react';
import { useChatSocket } from '../hooks/useChatSocket';
import { ChatSocketContext } from './chat-socket-context-value';
import { LocationProvider } from './LocationProvider';
import { useSharedLocation } from '../hooks/useSharedLocation';

/**
 * Shares ONE `/ws/chat` connection between everything in the app shell that
 * talks to the main chat: the visible ChatPanel and the hands-free wake agent.
 *
 * There used to be two. `usePhoenixChatBridge` called `useChatSocket()` itself
 * and Layout mounted it, so the wake agent held a SECOND, hidden connection to
 * the same server-side chat session. Everything awkward about that agent
 * followed from it: two capture pipelines fighting over the STT worker's single
 * stream, a one-sided transcript patched by re-injecting the spoken turn through
 * a window event, and a reply-correlation heuristic that existed only because
 * the reply arrived on a socket the UI was not reading. On one socket the
 * optimistic user message and the reply both land in the panel by themselves.
 *
 * Mounted in Layout ABOVE both consumers (the same reason WorkspaceAgentProvider
 * sits above the workspace surface switcher).
 *
 * The consumer hook lives at `hooks/useSharedChatSocket.ts` and the raw context
 * object at `./chat-socket-context-value.ts`, so this file exports only a
 * component.
 */
export function ChatSocketProvider({ children }: { children: ReactNode }) {
  return (
    <LocationProvider>
      <ChatSocketWithLocation>{children}</ChatSocketWithLocation>
    </LocationProvider>
  );
}

/**
 * The socket, wired to the app's ONE location state.
 *
 * The nesting is the point: `LocationProvider` sits ABOVE this, so the position
 * the header toggle warms is the same one every outgoing turn reads. Attaching
 * it here rather than in a composer is what stopped spoken turns from silently
 * carrying nothing -- the wake agent calls `sendPrompt` directly and never went
 * near ChatPanel, where the rule used to live.
 */
function ChatSocketWithLocation({ children }: { children: ReactNode }) {
  const { locationForTurn } = useSharedLocation();
  const socket = useChatSocket(useMemo(() => ({ locationForTurn }), [locationForTurn]));

  return <ChatSocketContext.Provider value={socket}>{children}</ChatSocketContext.Provider>;
}
