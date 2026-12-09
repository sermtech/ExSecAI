import { useCallback, useEffect, useRef } from 'react';
import type { UseCaptureRecorder } from './useCaptureRecorder';
import type { UseCaptureDevice } from './useCaptureDevice';
import type { CaptureSources } from '../lib/types/capture';
import { START_RECORDING_EVENT, type StartRecordingDetail } from '../lib/capability-client-actions';

/**
 * The ONE start path of the app-level recorder (`components/Layout.tsx`), shared
 * by the header's Rec key (`toggleCapture`) and a chat capability
 * card's "Start recording" (the `exsecai:start-recording` window event,
 * docs/plans/2026-09-28-chat-capabilities.md 6.7). Both resolve the DECLARED
 * device through `captureDevice.ensure` and this device's audio chain through
 * `resolveAudio`, then call the same `recorder.start` -- so there is one
 * recorder and one rule for which device and chain it records with.
 */
export function useCaptureControl(opts: {
  recorder: Pick<UseCaptureRecorder, 'recording' | 'start' | 'stop'>;
  captureDevice: Pick<UseCaptureDevice, 'ensure' | 'resolveAudio'>;
  askDeviceName: (suggested: string) => Promise<string | null>;
  sources: CaptureSources;
  showToast: (type: 'error', message: string) => void;
}): { toggleCapture: () => Promise<void> } {
  const { recorder, captureDevice, askDeviceName, sources, showToast } = opts;

  /** Resolves with the new capture's id, or null when the user abandoned the device picker. */
  const startCapture = useCallback(async (): Promise<string | null> => {
    const device = await captureDevice.ensure(askDeviceName);
    if (!device) return null;
    const capture = await recorder.start({
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      sources,
      // Read now, not held in state: a tuning change applies to the NEXT
      // capture rather than to the middle of one the user is already making.
      audio: await captureDevice.resolveAudio(device.deviceId),
    });
    return capture.id;
  }, [recorder, captureDevice, askDeviceName, sources]);

  const toggleCapture = useCallback(async () => {
    try {
      if (recorder.recording) {
        await recorder.stop();
        return;
      }
      await startCapture();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    }
  }, [recorder, startCapture, showToast]);

  // The listener reads the latest values through a ref, so it is attached once
  // and a re-render between the tap and the event cannot drop the request.
  const latest = useRef({ recording: recorder.recording, startCapture });
  useEffect(() => { latest.current = { recording: recorder.recording, startCapture }; });

  useEffect(() => {
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<StartRecordingDetail>).detail;
      detail.handled = true;
      // A card must never claim a recording it did not start, so an existing
      // one is refused rather than reported as the card's job.
      if (latest.current.recording) {
        detail.reply({ error: 'A recording is already running on this device' });
        return;
      }
      latest.current.startCapture().then(
        (captureId) => detail.reply(captureId
          ? { captureId }
          : { error: 'No capture device was chosen, so nothing is recording' }),
        (err: unknown) => detail.reply({ error: err instanceof Error ? err.message : String(err) }),
      );
    };
    window.addEventListener(START_RECORDING_EVENT, onRequest);
    return () => window.removeEventListener(START_RECORDING_EVENT, onRequest);
  }, []);

  return { toggleCapture };
}
