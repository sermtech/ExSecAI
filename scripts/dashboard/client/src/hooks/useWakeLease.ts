/**
 * The wake lease: WHO listens for the wake word, and the ONE way to move it.
 *
 * `voice.json` holds `wake.listener` -- a single declared capture device id, or
 * null for nobody -- and a device is armed if and only if that name is its own.
 * That shape is the fix for the 2026-08-18 defect: a boolean is one copy per
 * device, so "two devices are listening" was expressible, and when two really
 * were, they opened a turn 62 ms apart and destroyed each other's transcripts.
 * A name cannot hold two values, so claiming it here releases it there and
 * nothing has to detect anything.
 *
 * Everything that moves the lease goes through `setListening`, so the rule about
 * WHAT gets written -- this device's id, or null, never another device's -- has
 * one home. The header pill, the settings panel and the agent's own
 * self-disable-on-failure path are all callers.
 *
 * It also resolves the id to the friendly name in the server's capture-device
 * registry (`dev-xxxxxxxxxxxx` = "iPhone"), because an id is not an answer to
 * "why is my phone not responding". One resolver, so the pill and the panel
 * cannot describe the same lease differently.
 */
import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';

import { voiceLog } from '../lib/voiceLog';
import { listCaptureDevices } from '../lib/api/captures';
import { readCaptureDeviceId } from '../lib/captureDeviceId';
import { useVoiceConfig } from './useVoiceConfig';
import { useWakeTuning } from './useWakeTuning';

/**
 * Shown when a browser that was never named tries to claim the lease directly.
 *
 * It used to say "long-press the Phoenix button", which was true and awful: the
 * long press names the device AND starts a recording, so the only route to
 * arming the wake word opened a microphone on the room. Since 2026-08-20 the
 * header button's ordinary TAP declares the device by itself (Layout#
 * enablePhoenix) and records nothing, so that is where this points.
 */
export const UNNAMED_DEVICE_REFUSAL =
  'Tap Hey Phoenix in the header first -- it names this device without recording.';

export interface WakeLease {
  /** Is the wake agent listening on THIS device? The value the agent obeys. */
  isThisDevice: boolean;
  /** The device the lease names, or null when nobody is listening. */
  listener: string | null;
  /** Its friendly name, or null while unknown (still loading, or a lease left by
   *  a device since removed from the registry). */
  listenerName: string | null;
  /** False when this browser has never been named -- the one reason it can never
   *  hold the lease, and something the UI has to be able to say out loud. */
  thisDeviceIsNamed: boolean;
  /**
   * One sentence, always safe to render: "Listening on this device",
   * "Listening on iPhone", "Nobody is listening", or
   * "This device has not been named yet".
   */
  description: string;
  /**
   * Move the lease. `true` writes THIS device's id; `false` writes null and
   * never a name, because handing it on would open a microphone in a room
   * nobody chose. Returns false when the claim was REFUSED (this browser has no
   * declared device), so a caller can say why rather than showing a switch that
   * silently stays off.
   */
  setListening: (value: boolean) => boolean;
}

export function useWakeLease(): WakeLease {
  const { enabled, listener, deviceId } = useWakeTuning();
  const { update } = useVoiceConfig();

  // The registry query `useCaptureAudioSettings` already runs, shared by cache
  // key. Skipped when there is no OTHER device to name: resolving our own name
  // is not needed to say "this device", and an always-on request would spend a
  // round trip on every page load to answer "nobody".
  const { data: devices } = useQuery({
    queryKey: ['capture-devices'],
    queryFn: listCaptureDevices,
    enabled: listener !== null && listener !== deviceId,
  });

  const listenerName = listener === null
    ? null
    : devices?.find((d) => d.deviceId === listener)?.name ?? null;

  const setListening = useCallback((value: boolean): boolean => {
    if (!value) {
      voiceLog('wake lease released');
      update({ wake: { listener: null } });
      return true;
    }
    // Re-read rather than trusting the render-time value. Declaring a device and
    // claiming the lease now happen in ONE user action (Layout#enablePhoenix),
    // and the declaration lands in localStorage before this runs but cannot have
    // re-rendered this hook yet -- so the closed-over `deviceId` is still null
    // and the claim would refuse the very device it just created.
    const id = deviceId ?? readCaptureDeviceId();
    if (!id) {
      voiceLog('wake lease REFUSED -- this browser has no declared device');
      return false;
    }
    voiceLog('wake lease claimed', { deviceId: id });
    update({ wake: { listener: id } });
    return true;
  }, [update, deviceId]);

  let description: string;
  if (enabled) description = 'Listening on this device';
  else if (listener !== null) description = `Listening on ${listenerName ?? listener}`;
  else if (deviceId === null) description = 'This device has not been named yet';
  else description = 'Nobody is listening';

  return {
    isThisDevice: enabled,
    listener,
    listenerName,
    thisDeviceIsNamed: deviceId !== null,
    description,
    setListening,
  };
}
