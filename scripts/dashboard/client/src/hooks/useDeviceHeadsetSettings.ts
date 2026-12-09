/**
 * The headset button setting THIS device holds (docs/plans/2026-10-21-headset-button.md):
 * whether the page reacts to the headset's middle button, and whether a stop only
 * inserts the dictation or also sends it.
 *
 * Per device because only the browser the headset is plugged into should take
 * over Media Session play/pause -- every other tab of this app must leave a music
 * player alone. Stored on the capture-device registry, NOT localStorage, for the
 * reason `useDeviceWakeSettings` gives: localStorage is per ORIGIN and this app
 * answers on four, so one phone would hold four answers. Sibling of that hook and
 * shares its `['capture-devices']` query, so the three cost one request.
 *
 * An undeclared browser has no setting and the button is off there. That is not
 * an error: the declaration is the ordinary tap on Hey Phoenix.
 */
import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { useCaptureDeviceId } from '../lib/captureDeviceId';
import { useToast } from './useToast';
import type { DeviceHeadsetSettings } from '../lib/types/capture';

/** Absent keys: off, and insert only -- sending is the choice a user makes. */
export const DEVICE_HEADSET_DEFAULTS: Readonly<DeviceHeadsetSettings> = Object.freeze<DeviceHeadsetSettings>({
  enabled: false,
  output: 'composer',
});

export type DeviceHeadsetPatch = Partial<DeviceHeadsetSettings>;

export interface UseDeviceHeadsetSettings {
  /** Resolved: the device's values over the defaults. */
  headset: DeviceHeadsetSettings;
  /** True once this device has been named, which is what makes a save possible. */
  isDeclared: boolean;
  update: (patch: DeviceHeadsetPatch) => void;
  saving: boolean;
}

/**
 * The READ half, with no toast dependency -- `useHeadsetButton` runs in Layout,
 * and a missing provider must not take the button down (the split
 * `useDeviceWakeOverrides` makes for the same reason). Stable by value.
 */
export function useDeviceHeadset(): DeviceHeadsetSettings {
  // The reactive read: the id is declared MID-SESSION on the first Phoenix tap.
  const deviceId = useCaptureDeviceId();
  const query = useQuery({
    queryKey: ['capture-devices'],
    queryFn: listCaptureDevices,
    enabled: !!deviceId,
  });
  const own = query.data?.find(d => d.deviceId === deviceId)?.headset;
  const enabled = own?.enabled ?? DEVICE_HEADSET_DEFAULTS.enabled;
  const output = own?.output ?? DEVICE_HEADSET_DEFAULTS.output;
  return useMemo(() => ({ enabled, output }), [enabled, output]);
}

/** The read half plus the save, for the settings card. */
export function useDeviceHeadsetSettings(): UseDeviceHeadsetSettings {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const deviceId = useCaptureDeviceId();
  const headset = useDeviceHeadset();

  const mutation = useMutation({
    mutationFn: (patch: DeviceHeadsetPatch) => {
      if (!deviceId) throw new Error('this device has not been declared yet');
      return updateCaptureDeviceSettings(deviceId, { headset: patch });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['capture-devices'] }); },
    onError: (err: unknown) =>
      showToast('error', `Save headset settings failed: ${(err as Error).message}`),
  });

  const update = useCallback((patch: DeviceHeadsetPatch) => mutation.mutate(patch), [mutation]);

  return { headset, isDeclared: deviceId !== null, update, saving: mutation.isPending };
}
