import { useEffect, useRef } from 'react';
import { postLocation } from '../lib/api';
import type { GeoReading } from '../lib/geolocation';

/** How often the visible tab reports the phone's position to the server. */
export const LOCATION_HEARTBEAT_MS = 5 * 60 * 1000;

/*
 * Whether the last beat had no fix. Module state, not a ref: the heartbeat's
 * owner remounts on navigation, and "still no fix" is not news on the next
 * route either (CROSS-18: the same warning 74 times across one sweep). The
 * warning is said once when fixes stop and again only after one came back.
 */
let lastBeatHadNoFix = false;

/**
 * While sharing is ON and the tab is visible, post the position to the server
 * now and then every 5 minutes, so a scheduled prompt can read the latest fix
 * (server: `routes/system/location.js`). Hidden tab or sharing off stops the
 * timer; becoming visible posts immediately. A failed fix or post is logged and
 * dropped -- the next beat tries again, and a chat turn is never affected.
 *
 * `getFix` is supplied by the caller (the shared sharing state) so a beat reuses
 * a fresh held fix instead of asking the device a second time. It returns null
 * when no fix is available; the caller records why.
 */
export function useLocationHeartbeat(enabled: boolean, getFix: () => Promise<GeoReading | null>) {
  const getFixRef = useRef(getFix);
  useEffect(() => { getFixRef.current = getFix; }, [getFix]);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    const beat = async () => {
      try {
        const reading = await getFixRef.current();
        if (cancelled) return;
        if (!reading) {
          if (!lastBeatHadNoFix) console.warn('[location heartbeat] no fix this beat (said once until a fix returns)');
          lastBeatHadNoFix = true;
          return;
        }
        lastBeatHadNoFix = false;
        await postLocation(reading);
      } catch (err) {
        console.warn('[location heartbeat] post failed:', err);
      }
    };
    const stop = () => {
      if (timer !== null) { clearInterval(timer); timer = null; }
    };
    const start = () => {
      stop();
      void beat();
      timer = setInterval(() => { void beat(); }, LOCATION_HEARTBEAT_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled]);
}
