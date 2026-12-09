import { createContext, useContext } from 'react';
import type { StreamHubClient } from '../lib/stream-hub-client';

/** The raw context object lives in its own non-component file so
 *  StreamHubProvider.tsx exports only components
 *  (satisfies react-refresh/only-export-components). Mirrors
 *  contexts/chat-socket-context-value.ts. */
export const StreamHubContext = createContext<StreamHubClient | null>(null);

/**
 * The ONE multiplexed SSE connection. Fails fast rather than silently opening a
 * second connection: every snapshot hook must sit under the provider.
 */
export function useStreamHubClient(): StreamHubClient {
  const client = useContext(StreamHubContext);
  if (!client) throw new Error('useStreamHubClient must be used inside a StreamHubProvider');
  return client;
}
