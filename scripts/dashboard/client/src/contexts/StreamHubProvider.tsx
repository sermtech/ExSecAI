import { useEffect, useState, type ReactNode } from 'react';
import { StreamHubClient } from '../lib/stream-hub-client';
import { BASE } from '../lib/api/base';
import { StreamHubContext } from './stream-hub-context-value';
import { isMicLive, subscribeMicLiveness } from '../lib/micLiveness';

/**
 * Owns the app's SINGLE EventSource.
 *
 * Mounted ABOVE the router in App.tsx so it survives every route change: the
 * connection is what the six-per-origin browser limit is spent on, and tearing
 * it down and rebuilding it per navigation would reintroduce the stall this
 * exists to remove.
 *
 * Tab visibility is handled HERE rather than per hook -- one connection, one
 * pause decision. Every topic's snapshot is re-sent on reconnect.
 *
 * THE GAP IS NO LONGER FREE, and the old wording here ("pausing costs nothing but
 * the gap itself") was true only while nothing acted on it. `useVoiceWatch` now
 * SPEAKS when a council or ralph loop finishes, so a run that completes while this
 * tab is hidden is announced on return rather than at the moment it happens. That
 * deferral is deliberate, and the pause stays, for three reasons:
 *   - the six-per-origin connection limit is per BROWSER, not per tab, so an
 *     un-paused hidden tab spends one of six permanently; three open tabs plus
 *     `useLastLogLine` during a task run is how the 2026-07-28 starvation came back;
 *   - there is NO cross-tab coordination in this client (no BroadcastChannel, no
 *     navigator.locks, no leader election), so every un-paused tab would announce
 *     the same finished run in unison;
 *   - a backgrounded MOBILE tab loses its connections to the OS anyway, so the
 *     eyes-free case this would supposedly serve is not served.
 * If eyes-free-while-hidden ever has to work, the honest routes are the existing
 * `notify` (Telegram) path, or leader election plus a readback-only topic subset.
 *
 * ONE EXCEPTION, and it is a safety valve rather than an eyes-free feature: a
 * hidden tab HOLDING A LIVE MICROPHONE stays connected. The wake lease's remote
 * disarm travels only on this connection (`useVoiceConfigStream`, the `voice`
 * topic), and hidden is precisely the state a hands-free device sits in -- the
 * microphone does not pause on hidden, so pausing its disarm channel leaves an
 * open microphone nobody can switch off remotely. Measured 2026-08-27 on the
 * live root: a disarm PUT at 15:21:47Z reached the capturing tab at 15:29:22Z,
 * 7.5 minutes later on the visibility return, after the tab had fired and
 * DELIVERED a second five-minute wake turn on a lease it no longer held. The
 * connection cost is bounded by the exception's own condition: it is paid only
 * while a microphone is deliberately open, which is never the idle-background
 * case the pause exists for. `lib/micLiveness.ts` is the signal, published by
 * the audio-session leaf.
 */
export function StreamHubProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => new StreamHubClient({ baseUrl: `${BASE}/stream` }));

  // open/close are a PAIR on the one client: StrictMode (dev) runs this
  // effect, its cleanup and the effect again on the same instance, so the
  // cleanup's close must be undone here or the stream never connects.
  useEffect(() => {
    client.open();
    const applyPause = () => client.setPaused(document.hidden && !isMicLive());
    applyPause();
    document.addEventListener('visibilitychange', applyPause);
    // The mic can open or close while the tab is already hidden; both edges
    // must re-run the decision, or the exception only works if the mic was
    // live at the moment the tab went hidden.
    const unsubscribe = subscribeMicLiveness(applyPause);
    return () => {
      document.removeEventListener('visibilitychange', applyPause);
      unsubscribe();
      client.close();
    };
  }, [client]);

  return <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>;
}
