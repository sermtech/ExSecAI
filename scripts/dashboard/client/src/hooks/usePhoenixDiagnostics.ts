import { useEffect, useState } from 'react';
import {
  EMPTY_PHOENIX_DIAGNOSTICS,
  PHOENIX_DIAGNOSTICS_EVENT,
  readStaticPhoenixDiagnostics,
  type PhoenixDiagnostics,
} from '../lib/phoenixDiagnostics';

/**
 * Subscribes to the diagnostics snapshot broadcast by Layout's usePhoenix
 * instance (window CustomEvent -- see PHOENIX_DIAGNOSTICS_EVENT in
 * phoenixDiagnostics.ts), mirroring useWakeTelemetry.ts. Lets
 * VoiceSettingsPanel show a live "Voice diagnostics" readout without a React
 * context or prop drilling.
 *
 * The three static fields (secureContext/hasMediaDevices/crossOriginIsolated)
 * are seeded immediately from the current page so they are visible even
 * before any usePhoenix instance has published (or when Phoenix has never
 * been enabled) -- only audioSampleRate/audioState/error stay null until a
 * real usePhoenix instance publishes a snapshot.
 */
export function usePhoenixDiagnostics(): PhoenixDiagnostics {
  const [diagnostics, setDiagnostics] = useState<PhoenixDiagnostics>(() => ({
    ...EMPTY_PHOENIX_DIAGNOSTICS,
    ...readStaticPhoenixDiagnostics(),
  }));

  useEffect(() => {
    const handleDiagnostics = (e: Event) => {
      const detail = (e as CustomEvent<PhoenixDiagnostics>).detail;
      if (detail) setDiagnostics(detail);
    };
    window.addEventListener(PHOENIX_DIAGNOSTICS_EVENT, handleDiagnostics);
    return () => window.removeEventListener(PHOENIX_DIAGNOSTICS_EVENT, handleDiagnostics);
  }, []);

  return diagnostics;
}
