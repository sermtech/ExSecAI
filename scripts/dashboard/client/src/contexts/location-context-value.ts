import { createContext } from 'react';
import type { LocationSharing } from '../hooks/useLocationSharing';

/**
 * The raw context object, in its own module so `LocationProvider.tsx` exports
 * only a component (fast refresh) -- the same split as `chat-socket-context-value.ts`.
 */
export const LocationContext = createContext<LocationSharing | null>(null);
