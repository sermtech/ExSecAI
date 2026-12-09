/**
 * The wake tuning actually IN FORCE on this device.
 *
 * Read by BOTH the running wake session (which obeys it) and the settings panel
 * (which displays it), deliberately through one hook: a panel that shows a
 * different value from the one the agent obeys is exactly the divergence Phase 4c
 * removed, and re-deriving the rule in two places is how it comes back.
 *
 * Two shapes live here, and the difference is deliberate:
 *
 *  - THE SWITCH IS A LEASE, not a preference. `voice.json` names the ONE device
 *    that listens (`wake.listener`) and this device is armed if and only if that
 *    name is its own. A device with no declared name can never match, so it is
 *    never armed -- `deviceId` and `listener` are both reported so the UI can say
 *    WHY rather than showing an off switch with no explanation.
 *  - INTERRUPT AND QUICK RE-ARM stay a shared seed plus a per-device override,
 *    because several devices may legitimately hold different answers: those two
 *    trade latency against the app waking on its own voice, which is a property
 *    of the room. See hooks/useDeviceWakeSettings.ts.
 *
 * The identity is the DECLARED capture device (lib/captureDeviceId.ts), not a
 * second identity of this hook's own: the app already has exactly one answer to
 * "which device is this", it is user-declared because nothing automatic works
 * here, and the registry already holds its friendly name -- and, since
 * 2026-08-20, that same registry holds the override the two fields below
 * resolve against.
 *
 * THIS IS THE ONE PLACE THAT PAIR IS RESOLVED. The server deliberately sends the
 * override RAW rather than a resolved twin (unlike the recorder's audio chain),
 * because the shared half arrives here on the `voice` SSE topic and changes
 * live -- a value resolved on the server would be stale the moment it moved.
 */
import { useVoiceConfig } from './useVoiceConfig';
import { useCaptureDeviceId } from '../lib/captureDeviceId';
import { useDeviceWakeOverrides } from './useDeviceWakeSettings';

export interface WakeTuning {
  /** Is the hands-free agent listening on THIS device? True only when the lease
   *  names this device, which by construction no other device can also match. */
  enabled: boolean;
  /** The device the lease names, or null when nobody is listening. */
  listener: string | null;
  /** This origin's declared capture device, or null if it has never been named.
   *  An unnamed device cannot hold the lease, and the UI has to say so. */
  deviceId: string | null;
  /** May the wake word interrupt a reply being read aloud? */
  bargeIn: boolean;
  /** Listen again ~2s after a reply instead of ~5s. */
  quickRearm: boolean;
  /** True when the value above came from THIS device rather than the shared
   *  default -- the panel needs to say so, and to offer a way back. */
  bargeInIsDeviceValue: boolean;
  quickRearmIsDeviceValue: boolean;
}

export function useWakeTuning(): WakeTuning {
  const { config } = useVoiceConfig();
  const overrides = useDeviceWakeOverrides();
  // Re-read on the CustomEvent, because the id is declared mid-session on the
  // first Phoenix or Rec tap: a hook that read it once at mount would compare against
  // null for the life of the page.
  const deviceId = useCaptureDeviceId();
  const shared = config.wake;
  const listener = shared.listener ?? null;

  return {
    // `deviceId !== null` first: without it two nulls compare equal and every
    // browser that never declared a device would arm itself the moment nobody
    // held the lease -- an open microphone in a room nobody named.
    enabled: deviceId !== null && listener === deviceId,
    listener,
    deviceId,
    // `??`, never `||`: an override of FALSE is a value, and `||` would silently
    // discard "quick re-arm off on this device" because the shared default is true.
    bargeIn: overrides.bargeIn ?? shared.bargeIn,
    quickRearm: overrides.quickRearm ?? shared.quickRearm,
    bargeInIsDeviceValue: overrides.bargeIn !== undefined,
    quickRearmIsDeviceValue: overrides.quickRearm !== undefined,
  };
}
