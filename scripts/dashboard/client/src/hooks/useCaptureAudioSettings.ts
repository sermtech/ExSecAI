/**
 * The background recorder's audio chain FOR THIS DEVICE.
 *
 * Two values matter and the panel needs both: what this device OVERRIDES (so a
 * control can say whether the value shown is its own or inherited) and what it
 * will actually RECORD with. The second is resolved by the server, not here --
 * a second implementation of "an override wins, an absent key inherits, and
 * `false` is a value" is exactly how a `false` starts being read as an absence,
 * which is the bug `useWakeTuning` had to avoid on the same shape of data.
 *
 * Per device because gain, echo cancellation and noise suppression are
 * properties of the ROOM and the microphone rather than of the account. Stored
 * on the server's device registry rather than in localStorage, which is per
 * ORIGIN: this app answers on four addresses, and the wake tuning that did keep
 * its overrides in the browser ended up with one laptop holding four diverging
 * copies of one setting.
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { readCaptureDeviceId } from '../lib/captureDeviceId';
import { useToast } from './useToast';
import type { CaptureAudioSettings, CaptureDevice } from '../lib/types/capture';

export interface UseCaptureAudioSettings {
  /** Null until this origin has declared which device it is. */
  device: CaptureDevice | null;
  /** What recording will actually use, or null before the device is known. */
  audio: CaptureAudioSettings | null;
  /** True when this device carries its own value for that key. */
  isOverridden: (key: keyof CaptureAudioSettings) => boolean;
  /** Save one or more keys. `null` clears an override back to inheriting. */
  update: (patch: Partial<Record<keyof CaptureAudioSettings, number | boolean | null>>) => void;
  saving: boolean;
}

export function useCaptureAudioSettings(): UseCaptureAudioSettings {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const deviceId = typeof localStorage === 'undefined' ? null : readCaptureDeviceId();

  const query = useQuery({
    queryKey: ['capture-devices'],
    queryFn: listCaptureDevices,
    // Only meaningful once this origin knows which device it is -- until then
    // there is nothing to show and nothing to tune.
    enabled: !!deviceId,
  });

  const device = query.data?.find(d => d.deviceId === deviceId) ?? null;

  const mutation = useMutation({
    mutationFn: (patch: Partial<Record<keyof CaptureAudioSettings, number | boolean | null>>) => {
      if (!deviceId) throw new Error('this device has not been declared yet');
      return updateCaptureDeviceSettings(deviceId, { audio: patch });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['capture-devices'] }); },
    onError: (err: unknown) =>
      showToast('error', `Save recording settings failed: ${(err as Error).message}`),
  });

  const isOverridden = useCallback(
    (key: keyof CaptureAudioSettings) => device?.audio?.[key] !== undefined,
    [device],
  );

  const update = useCallback(
    (patch: Partial<Record<keyof CaptureAudioSettings, number | boolean | null>>) =>
      mutation.mutate(patch),
    [mutation],
  );

  return {
    device,
    audio: device?.audioResolved ?? null,
    isOverridden,
    update,
    saving: mutation.isPending,
  };
}
