// @vitest-environment jsdom
/**
 * The app-level recorder's ONE start path (mounted in Layout), reached two ways:
 * the header's Rec key (`toggleCapture`) and a chat card's
 * `exsecai:start-recording` window event. The recorder and the device resolver
 * are faked; what is pinned is that the event goes through the SAME
 * ensure -> resolveAudio -> recorder.start chain and answers with the capture id.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useCaptureControl } from './useCaptureControl';
import { requestStartRecording } from '../lib/capability-client-actions';
import type { Capture, CaptureAudioSettings } from '../lib/types/capture';

afterEach(() => cleanup());

const AUDIO = { gain: 1 } as unknown as CaptureAudioSettings;

function setup({ recording = false, device = { deviceId: 'dev-1', deviceName: 'Laptop' } as { deviceId: string; deviceName: string } | null } = {}) {
  const recorder = {
    recording,
    start: vi.fn(async () => ({ id: 'cap-42' }) as unknown as Capture),
    stop: vi.fn(async () => {}),
  };
  const captureDevice = {
    ensure: vi.fn(async () => device as never),
    resolveAudio: vi.fn(async () => AUDIO),
  };
  const askDeviceName = vi.fn(async () => 'Laptop');
  const showToast = vi.fn();
  const view = renderHook(() => useCaptureControl({
    recorder, captureDevice, askDeviceName, sources: 'mic', showToast,
  }));
  return { recorder, captureDevice, askDeviceName, showToast, view };
}

describe('useCaptureControl: the chat start-recording request', () => {
  it('starts the recorder through the device path and answers with the capture id', async () => {
    const { recorder, captureDevice, askDeviceName } = setup();
    let captureId = '';
    await act(async () => { captureId = await requestStartRecording(); });
    expect(captureId).toBe('cap-42');
    expect(captureDevice.ensure).toHaveBeenCalledWith(askDeviceName);
    expect(captureDevice.resolveAudio).toHaveBeenCalledWith('dev-1');
    expect(recorder.start).toHaveBeenCalledWith({
      deviceId: 'dev-1', deviceName: 'Laptop', sources: 'mic', audio: AUDIO,
    });
  });

  it('refuses when this device is already recording -- a card never claims a recording it did not start', async () => {
    const { recorder } = setup({ recording: true });
    await expect(requestStartRecording()).rejects.toThrow('A recording is already running on this device');
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('reports an abandoned device picker as an error, not a capture', async () => {
    const { recorder } = setup({ device: null });
    await expect(requestStartRecording()).rejects.toThrow('No capture device was chosen');
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('carries the recorder refusal through to the card', async () => {
    const { recorder } = setup();
    recorder.start.mockRejectedValueOnce(new Error('Permission denied'));
    await expect(requestStartRecording()).rejects.toThrow('Permission denied');
  });

  it('with the hook unmounted nothing is listening, and the request says so', async () => {
    const { view } = setup();
    view.unmount();
    await expect(requestStartRecording()).rejects.toThrow('No recorder is listening in this window');
  });
});

describe('useCaptureControl: toggleCapture (the Rec key) is unchanged', () => {
  it('starts through the same path when idle', async () => {
    const { recorder, view } = setup();
    await act(async () => { await view.result.current.toggleCapture(); });
    expect(recorder.start).toHaveBeenCalledTimes(1);
  });

  it('stops when recording', async () => {
    const { recorder, view } = setup({ recording: true });
    await act(async () => { await view.result.current.toggleCapture(); });
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('toasts a failure', async () => {
    const { recorder, showToast, view } = setup();
    recorder.start.mockRejectedValueOnce(new Error('Permission denied'));
    await act(async () => { await view.result.current.toggleCapture(); });
    expect(showToast).toHaveBeenCalledWith('error', 'Permission denied');
  });
});
