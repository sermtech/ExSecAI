import type { ReactNode } from 'react';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';

/** A stream hub that never sends a snapshot: for a page test that mounts a snapshot hook it does not exercise. */
const NULL_CLIENT = {
  subscribe: () => () => {},
  isConnected: () => true,
  onStatusChange: () => () => {},
} as unknown as StreamHubClient;

export const NullStreamHub = ({ children }: { children: ReactNode }) => (
  <StreamHubContext.Provider value={NULL_CLIENT}>{children}</StreamHubContext.Provider>
);
