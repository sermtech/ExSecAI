/**
 * "Speak replies on this device" (docs/plans/2026-10-27-tts-per-device-spec.md
 * D2): whether THIS browser reads a reply aloud by itself. It is one of the four
 * conditions `useChatTts` ANDs (D3); `output.enabled` stays the system switch
 * and `output.autoplay` is the desk PC's switch only (D5).
 *
 * Per device and on the capture-device registry, NOT localStorage, for the
 * reason `useDeviceWakeSettings` gives (localStorage is per ORIGIN and this app
 * answers on four). Sibling of `useDeviceHeadsetSettings` on the same
 * `['capture-devices']` query, so the siblings cost one request.
 *
 * ABSENT = OFF, and an undeclared browser is off: a new device stays silent
 * until the owner switches it on (the wake word's posture). Turning it on in an
 * undeclared browser NAMES the device first, through Layout's existing picker
 * (`requestDeviceDeclaration`), then saves on the device it became.
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { requestDeviceDeclaration, useCaptureDeviceId } from '../lib/captureDeviceId';
import { useToast } from './useToast';
import type { DeviceSpeechSettings } from '../lib/types/capture';

export type DeviceSpeechPatch = Partial<DeviceSpeechSettings>;

export interface UseDeviceSpeech {
  /** This device reads replies aloud by itself. False when absent or undeclared. */
  autoplay: boolean;
  /** True once this browser has been named, which is what makes a save possible. */
  isDeclared: boolean;
  /** Save. Turning it ON in an undeclared browser asks for a name first. */
  update: (patch: DeviceSpeechPatch) => void;
  saving: boolean;
}

/** The READ half, with no toast dependency (the split `useDeviceHeadset` makes). */
export function useDeviceSpeechAutoplay(): boolean {
  // The reactive read: the id can be declared MID-SESSION.
  const deviceId = useCaptureDeviceId();
  const query = useQuery({
    queryKey: ['capture-devices'],
    queryFn: listCaptureDevices,
    enabled: !!deviceId,
  });
  return query.data?.find((d) => d.deviceId === deviceId)?.speech?.autoplay === true;
}

/** The read half plus the save, for the chat header switch and Voice settings. */
export function useDeviceSpeech(): UseDeviceSpeech {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const deviceId = useCaptureDeviceId();
  const autoplay = useDeviceSpeechAutoplay();

  const mutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: DeviceSpeechPatch }) =>
      updateCaptureDeviceSettings(id, { speech: patch }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['capture-devices'] }); },
    onError: (err: unknown) =>
      showToast('error', `Save "Speak replies on this device" failed: ${(err as Error).message}`),
  });
  const { mutate } = mutation;

  const update = useCallback((patch: DeviceSpeechPatch) => {
    if (deviceId) {
      mutate({ id: deviceId, patch });
      return;
    }
    // Undeclared means off already: only turning it ON needs a device.
    if (patch.autoplay !== true) return;
    requestDeviceDeclaration().then(
      (id) => { if (id) mutate({ id, patch }); },
      (err: unknown) => showToast('error', `Name this device first: ${(err as Error).message}`),
    );
  }, [deviceId, mutate, showToast]);

  return { autoplay, isDeclared: deviceId !== null, update, saving: mutation.isPending };
}
