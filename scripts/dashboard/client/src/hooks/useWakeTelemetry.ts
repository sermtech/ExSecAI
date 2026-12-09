import { useEffect, useState } from 'react';
import {
  EMPTY_WAKE_TELEMETRY,
  PHOENIX_WAKE_TELEMETRY_EVENT,
  type WakeTelemetry,
} from '../lib/phoenixWakeTelemetry';

/**
 * Subscribes to the wake-score telemetry broadcast by Layout's usePhoenix
 * instance (a window CustomEvent -- see PHOENIX_WAKE_TELEMETRY_EVENT in
 * phoenixWakeTelemetry.ts, matching the tts_started/tts_done pattern in
 * useChatSocket.ts). Lets VoiceSettingsPanel show a live wake-score readout
 * without a React context or new props threaded through its several mount
 * points (LiveAssistPage, VoiceInput) -- those components have no reference
 * to Layout's usePhoenix instance today, and giving them one would mean
 * wrapping a large part of the tree in a new provider for a Phase 1 tuning
 * readout.
 *
 * Yields EMPTY_WAKE_TELEMETRY until Phoenix has published at least once
 * (never enabled, or no Layout mounted -- e.g. in an isolated component test).
 */
export function useWakeTelemetry(): WakeTelemetry {
  const [telemetry, setTelemetry] = useState<WakeTelemetry>(EMPTY_WAKE_TELEMETRY);

  useEffect(() => {
    const handleTelemetry = (e: Event) => {
      const detail = (e as CustomEvent<WakeTelemetry>).detail;
      if (detail) setTelemetry(detail);
    };
    window.addEventListener(PHOENIX_WAKE_TELEMETRY_EVENT, handleTelemetry);
    return () => window.removeEventListener(PHOENIX_WAKE_TELEMETRY_EVENT, handleTelemetry);
  }, []);

  return telemetry;
}
