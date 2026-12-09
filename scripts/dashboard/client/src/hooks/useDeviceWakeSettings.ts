/**
 * The wake overrides THIS DEVICE holds: barge-in and quick re-arm.
 *
 * Both trade latency against the app waking on its OWN voice, and that risk is a
 * property of the ROOM -- speaker volume, how far the microphone sits from it,
 * and how good this platform's echo canceller is. iOS and Chrome desktop differ
 * materially, so a value tuned by ear on the laptop is not evidence about the
 * iPad. SEVERAL DEVICES MAY LEGITIMATELY HOLD DIFFERENT ANSWERS, which is what
 * makes a shared default in `voice.json` plus a per-device override the right
 * shape for exactly these two.
 *
 * THE HANDS-FREE SWITCH IS NOT ONE OF THEM. It is a LEASE -- `wake.listener`
 * names the one device that listens -- because exactly one device may hold it
 * and a name cannot hold two values. See hooks/useWakeLease.ts.
 *
 * WHY THE SERVER AND NOT localStorage (moved 2026-08-20). The override used to
 * be a module-level store over `exsecai.voice.device`. localStorage is per
 * ORIGIN and this app answers on four of them -- localhost, the LAN IP, the
 * tailnet IP and the HTTPS port -- so one laptop held up to four copies of one
 * setting, diverging in silence. The declared capture-device registry already
 * solves that for the recorder's audio chain: identity is user-declared, so an
 * override keyed on the device id follows the physical machine across every
 * origin and survives a rename. This hook is the audio one's sibling and shares
 * its query cache key, so the two cost one request between them.
 *
 * A browser that has never NAMED itself simply has no overrides and inherits the
 * shared values. That is not an error state and must not be made into one: the
 * declaration happens on a user action, and a settings panel opened before it
 * still has to render.
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { useCaptureDeviceId } from '../lib/captureDeviceId';
import { useToast } from './useToast';
import type { DeviceWakeSettings } from '../lib/types/capture';

/** What one device overrides. An absent key means "use the shared value". */
export type DeviceWakeOverrides = Partial<DeviceWakeSettings>;

export interface UseDeviceWakeSettings {
  /** Only what THIS device overrides. Empty when it overrides nothing, when it
   *  has not been named, or before the registry has arrived. */
  overrides: DeviceWakeOverrides;
  /** True once this device has been named, which is what makes a save possible. */
  isDeclared: boolean;
  /** Save one or both keys. `null` clears an override back to inheriting. */
  update: (patch: Partial<Record<keyof DeviceWakeSettings, boolean | null>>) => void;
  saving: boolean;
}

/**
 * Referential stability matters: this is read through `useWakeTuning`, which
 * every wake consumer renders on. A fresh `{}` per call would give the live
 * session a new tuning object on every render.
 */
const EMPTY: DeviceWakeOverrides = Object.freeze({});

/**
 * The READ half, deliberately separate: it touches no context beyond the query
 * client.
 *
 * `useWakeTuning` renders in every hands-free surface, including the ambient orb
 * and the running session, and the write half below needs a ToastProvider to
 * report a failed save. Folding the two together would mean a missing toast
 * provider anywhere in that tree takes the MICROPHONE down -- a hard failure in
 * the voice path caused by an error-reporting dependency. One query, one cache
 * key, so the split costs no extra request.
 */
export function useDeviceWakeOverrides(): DeviceWakeOverrides {
  // The reactive read, not `readCaptureDeviceId`: the id is declared MID-SESSION
  // on the first tap of Hey Phoenix, and a hook that read it once at mount would
  // keep resolving against "no device" for the life of the page.
  const deviceId = useCaptureDeviceId();

  const query = useQuery({
    queryKey: ['capture-devices'],
    queryFn: listCaptureDevices,
    // Only meaningful once this origin knows which device it is. Until then
    // there is nothing to look up and nothing to tune.
    enabled: !!deviceId,
  });

  return query.data?.find(d => d.deviceId === deviceId)?.wake ?? EMPTY;
}

/** The read half plus the save, for the settings panel. */
export function useDeviceWakeSettings(): UseDeviceWakeSettings {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const deviceId = useCaptureDeviceId();
  const overrides = useDeviceWakeOverrides();

  const mutation = useMutation({
    mutationFn: (patch: Partial<Record<keyof DeviceWakeSettings, boolean | null>>) => {
      if (!deviceId) throw new Error('this device has not been declared yet');
      return updateCaptureDeviceSettings(deviceId, { wake: patch });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['capture-devices'] }); },
    onError: (err: unknown) =>
      showToast('error', `Save wake settings failed: ${(err as Error).message}`),
  });

  const update = useCallback(
    (patch: Partial<Record<keyof DeviceWakeSettings, boolean | null>>) => mutation.mutate(patch),
    [mutation],
  );

  return {
    overrides,
    isDeclared: deviceId !== null,
    update,
    saving: mutation.isPending,
  };
}
