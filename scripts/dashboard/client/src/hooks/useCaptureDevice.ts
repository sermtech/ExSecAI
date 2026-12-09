/**
 * Which device this browser is.
 *
 * Identity is USER-DECLARED, and it has to be. There is no honest automatic
 * signal: source IP diverges BY ROUTE on one machine (loopback vs the LAN
 * adapter vs Tailscale), `enumerateDevices()` ids are per-origin randomized by
 * the browser, and cookies are per-origin exactly like localStorage. This app is
 * reachable on four origins, so without someone saying which device is which,
 * one laptop presents as four and can run four concurrent captures of the same
 * room.
 *
 * So localStorage holds only a POINTER into the server-side registry
 * (`CONFIG/capture-devices.json`). Declaring the same NAME from a second origin
 * binds it to the same id, which is the entire mechanism for the four-origin
 * problem -- one tap per origin, once.
 */
import { useCallback, useState } from 'react';
import { listCaptureDevices, registerCaptureDevice } from '../lib/api/captures';
import type { CaptureAudioSettings } from '../lib/types/capture';
import { publishCaptureDeviceId, readCaptureDeviceId } from '../lib/captureDeviceId';

const NAME_KEY = 'exsecai.capture.deviceName';

export interface CaptureDevice {
  deviceId: string;
  deviceName: string;
}

/** A first suggestion only. The user confirms or replaces it -- see the header:
 *  an inferred name would defeat the whole point of declaring one. */
function suggestName(): string {
  if (typeof navigator === 'undefined') return 'This device';
  const ua = navigator.userAgent;
  if (/iPhone|iPad/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android phone';
  if (/Mac OS X/i.test(ua)) return 'Mac';
  return 'PC';
}

export interface UseCaptureDevice {
  /** What this origin is bound to, or null until it has been declared. */
  device: CaptureDevice | null;
  /**
   * Resolve this origin's device, asking for a name if it has never been
   * declared here. `askName` returns the chosen name, or null to abandon.
   */
  ensure: (askName: (suggested: string) => Promise<string | null> | string | null)
    => Promise<CaptureDevice | null>;
  /**
   * The audio chain this device records with: its own overrides over the shared
   * floor, RESOLVED BY THE SERVER so that rule has one implementation.
   *
   * Read at the moment recording starts rather than held in state, which is what
   * makes "a settings change applies to the next capture" true -- and true in
   * the direction that matters, since changing gain halfway through a recording
   * would be a change the user hears in the middle of one file.
   */
  resolveAudio: (deviceId: string) => Promise<CaptureAudioSettings>;
}

export function useCaptureDevice(): UseCaptureDevice {
  const [device, setDevice] = useState<CaptureDevice | null>(() => {
    if (typeof localStorage === 'undefined') return null;
    const deviceId = readCaptureDeviceId();
    const deviceName = localStorage.getItem(NAME_KEY);
    return deviceId && deviceName ? { deviceId, deviceName } : null;
  });

  const ensure = useCallback(async (
    askName: (suggested: string) => Promise<string | null> | string | null,
  ): Promise<CaptureDevice | null> => {
    if (device) return device;

    const chosen = await askName(suggestName());
    if (!chosen || !chosen.trim()) return null;

    // The SERVER decides the id. Declaring a name that already exists returns
    // the existing device, which is how two origins converge.
    const registered = await registerCaptureDevice(chosen.trim());
    const next = { deviceId: registered.deviceId, deviceName: registered.name };
    // PUBLISHED, not just stored: the chat socket puts this id on its URL so a
    // Phoenix turn can be marked in whatever capture is running here, and it
    // connected before this declaration existed. Without the notification the
    // whole of the first capture on a fresh origin would go unmarked.
    publishCaptureDeviceId(next.deviceId);
    localStorage.setItem(NAME_KEY, next.deviceName);
    setDevice(next);
    return next;
  }, [device]);

  const resolveAudio = useCallback(async (deviceId: string): Promise<CaptureAudioSettings> => {
    const found = (await listCaptureDevices()).find(d => d.deviceId === deviceId);
    // FAIL FAST. The recorder cannot guess a chain, and starting with the wrong
    // gain would be discovered in the transcript hours later rather than here.
    if (!found?.audioResolved) {
      throw new Error(`the server does not know this device (${deviceId}); re-declare it`);
    }
    return found.audioResolved;
  }, []);

  return { device, ensure, resolveAudio };
}
