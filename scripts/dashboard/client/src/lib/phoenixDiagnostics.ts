/**
 * "Hey Phoenix" on-device diagnostics -- pure helpers + the cross-instance
 * broadcast for the on-screen "Voice diagnostics" readout in
 * VoiceSettingsPanel. Exists because an iPhone gives no accessible console:
 * this is the only way to see WHY voice failed on the phone itself (secure
 * context, mediaDevices availability, crossOriginIsolated, the live
 * AudioContext's actual sample rate/state, and the last phoenix.error).
 *
 * Mirrors ../lib/phoenixWakeTelemetry.ts's pattern exactly (same throttled
 * publish interval in usePhoenix.ts, same window CustomEvent broadcast
 * shape) -- kept as a sibling module/event rather than folded into
 * WakeTelemetry so the well-tested wake-score equality/formatting helpers
 * stay untouched.
 */

export interface PhoenixDiagnostics {
  /** window.isSecureContext -- getUserMedia requires HTTPS/localhost on iOS.
   * Static for the page's lifetime; read once. */
  secureContext: boolean;
  /** !!navigator.mediaDevices -- undefined when the page is not a secure
   * context (common self-signed-cert-on-phone failure mode). Read once. */
  hasMediaDevices: boolean;
  /** window.crossOriginIsolated. Read once. */
  crossOriginIsolated: boolean;
  /** The live AudioContext's sampleRate while the mic session is active,
   * else null. */
  audioSampleRate: number | null;
  /** The live AudioContext's state ('running'/'suspended'/'closed') while
   * active, else null. */
  audioState: string | null;
  /** The last phoenix.error message, or null. */
  error: string | null;
}

/** Reads the three page-lifetime-constant fields once (not polled). */
export function readStaticPhoenixDiagnostics(): Pick<
  PhoenixDiagnostics,
  'secureContext' | 'hasMediaDevices' | 'crossOriginIsolated'
> {
  return {
    secureContext: typeof window !== 'undefined' ? !!window.isSecureContext : false,
    hasMediaDevices: typeof navigator !== 'undefined' && !!navigator.mediaDevices,
    crossOriginIsolated: typeof window !== 'undefined' ? !!window.crossOriginIsolated : false,
  };
}

export const EMPTY_PHOENIX_DIAGNOSTICS: PhoenixDiagnostics = {
  secureContext: false,
  hasMediaDevices: false,
  crossOriginIsolated: false,
  audioSampleRate: null,
  audioState: null,
  error: null,
};

/** Shallow-compares two snapshots (skip a redundant setState/publish from
 * the throttled publisher when nothing actually changed). */
export function phoenixDiagnosticsEqual(a: PhoenixDiagnostics, b: PhoenixDiagnostics): boolean {
  return (
    a.secureContext === b.secureContext &&
    a.hasMediaDevices === b.hasMediaDevices &&
    a.crossOriginIsolated === b.crossOriginIsolated &&
    a.audioSampleRate === b.audioSampleRate &&
    a.audioState === b.audioState &&
    a.error === b.error
  );
}

/** Cross-component broadcast (window CustomEvent, matching
 * PHOENIX_WAKE_TELEMETRY_EVENT) -- lets the STT settings modal show a live
 * readout of the ONE Layout-mounted usePhoenix instance's diagnostics
 * without a React context or prop drilling. */
export const PHOENIX_DIAGNOSTICS_EVENT = 'phoenix-diagnostics';
