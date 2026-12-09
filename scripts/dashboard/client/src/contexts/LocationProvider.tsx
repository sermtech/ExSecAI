import type { ReactNode } from 'react';
import { useLocationSharing } from '../hooks/useLocationSharing';
import { LocationContext } from './location-context-value';

/**
 * ONE location state for the whole shell.
 *
 * There used to be as many as the number of components that called
 * `useLocationSharing()` -- it is a plain hook, so the header toggle and the
 * chat send path each held their own `reading`, `failure` and warm fix. Two
 * consequences, both of which shipped:
 *
 *  - The toggle warmed a position on the click that only IT could see, so the
 *    send path re-fetched from cold on every single turn.
 *  - A refused or timed-out fix was recorded in the send path's copy, which
 *    nothing rendered, while the pill kept reading its own copy and stayed
 *    green. The UI said location was on and working through months of turns
 *    that carried nothing.
 *
 * The reading stays per-DEVICE by construction: it lives in this browser, is
 * never persisted, and the server stores none -- so a phone can only ever answer
 * with the phone's own position. Only the ON/OFF flag is server-wide (see
 * `useLocationSharing`).
 */
export function LocationProvider({ children }: { children: ReactNode }) {
  const location = useLocationSharing();

  return <LocationContext.Provider value={location}>{children}</LocationContext.Provider>;
}
