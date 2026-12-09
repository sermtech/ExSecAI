import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { fetchSettings, updateSettings } from '../lib/api';
import { useLocationHeartbeat } from './useLocationHeartbeat';
import {
  getReading, geoAvailability, isFresh,
  type GeoReading, type GeoFailure, type TurnLocation,
} from '../lib/geolocation';

/**
 * Location sharing: the header toggle, and the reading every chat turn carries
 * while it is on.
 *
 * The ENABLED flag reads and writes `location_enabled` on the shared
 * ['settings'] query, exactly like `useFastMode` -- server-wide, so it survives
 * a reload and, more importantly, survives the app being opened on a different
 * address. localStorage would not: it is per ORIGIN, and this app answers on
 * localhost, the LAN IP, the Tailscale IP and the https port, which is how the
 * barge-in flag came to hold four disagreeing copies on one laptop.
 *
 * The READING is deliberately NOT server state. It belongs to this device and
 * this moment, it goes stale in about two minutes, and the server has no way to
 * obtain it.
 */
export function useLocationSharing() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const enabled = !!data?.location_enabled;

  const [reading, setReading] = useState<GeoReading | null>(null);
  const [failure, setFailure] = useState<GeoFailure | null>(null);

  /**
   * The same reading the state holds, readable from the stable send-path
   * callback without re-creating it on every fix. Written only where the state
   * is written -- never mirrored during render, which React's compiler rejects
   * and which would read a value one render out of date anyway.
   */
  const readingRef = useRef<GeoReading | null>(null);
  const rememberReading = useCallback((next: GeoReading | null) => {
    readingRef.current = next;
    setReading(next);
  }, []);

  const mutation = useMutation({
    mutationFn: (next: boolean) => updateSettings({ location_enabled: next }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); },
  });

  /**
   * Fetch a fix, remembering the outcome either way. Never throws: it is called
   * from the send path, and a rejection there would cost the user their message.
   */
  const refresh = useCallback(async (): Promise<GeoReading | null> => {
    const result = await getReading();
    if (result.ok) {
      rememberReading(result.reading);
      setFailure(null);
      return result.reading;
    }
    setFailure(result.reason);
    // Keep the last good fix. A momentary timeout should not blank a position
    // that is still perfectly serviceable; freshness is what retires it.
    return null;
  }, [rememberReading]);

  /**
   * The switch, and the only place the held position changes hands.
   *
   * Switching ON warms a fix immediately, so the first question -- the one most
   * likely to be asked hands-free -- does not pay for a cold GPS lock. Switching
   * OFF drops the position rather than leaving it in memory.
   *
   * Both happen on the CLICK rather than in an effect watching `enabled`.
   * React's own rule is that an effect must not set state synchronously, and the
   * click is the real event anyway. Two consequences, stated rather than hidden:
   * after a reload with sharing already on there is no warm fix, so the first
   * question pays for one (often instant -- the browser may serve a cached fix,
   * see GEO_MAX_AGE_MS); and switching off from ANOTHER device leaves this one
   * holding its last fix until it reloads. Nothing is sent in either case --
   * `locationForTurn` and the server both gate on the setting.
   */
  const toggle = useCallback(() => {
    const next = !enabled;
    if (next) void refresh();
    else {
      rememberReading(null);
      setFailure(null);
    }
    mutation.mutate(next);
  }, [enabled, mutation, refresh, rememberReading]);

  /** A fix for the heartbeat: the held one while fresh, else ask the device. */
  const fixForHeartbeat = useCallback(async (): Promise<GeoReading | null> => {
    const held = readingRef.current;
    return isFresh(held, Date.now()) ? held : refresh();
  }, [refresh]);
  useLocationHeartbeat(enabled, fixForHeartbeat);

  /**
   * What the turn being sent right now should do about location.
   *
   * A stale fix is refreshed rather than sent: "what is near me" answered from
   * an hour-old position is confidently wrong, which is worse than declining.
   *
   * Three outcomes, not two. `off` and `failed` used to both be `null`, so a
   * device that COULD NOT deliver was indistinguishable from one that had been
   * asked not to -- and since this hook was instantiated separately by the
   * header pill and by the send path, the failure was recorded in a copy of the
   * state nobody was looking at. The pill stayed green while every send went
   * without a position. One instance now serves both, so the failure this
   * records is the failure the pill shows.
   */
  const locationForTurn = useCallback(async (): Promise<TurnLocation> => {
    if (!enabled) return { status: 'off' };
    const held = readingRef.current;
    if (isFresh(held, Date.now())) return { status: 'ok', reading: held! };
    const result = await getReading();
    if (result.ok) {
      rememberReading(result.reading);
      setFailure(null);
      return { status: 'ok', reading: result.reading };
    }
    setFailure(result.reason);
    // Keep the last good fix -- freshness, not a momentary timeout, is what
    // retires it -- but this TURN carries nothing, and says so.
    return { status: 'failed', reason: result.reason };
  }, [enabled, rememberReading]);

  return {
    enabled,
    /** Why it cannot work here, when it cannot. */
    availability: geoAvailability(),
    failure,
    reading,
    isPending: mutation.isPending,
    toggle,
    refresh,
    locationForTurn,
  };
}

export type LocationSharing = ReturnType<typeof useLocationSharing>;
