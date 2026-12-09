// @vitest-environment jsdom
/**
 * useDeviceSpeech -- THIS device's "Speak replies on this device" switch
 * (docs/plans/2026-10-27-tts-per-device-spec.md D2). Stored on the capture-device
 * registry beside `headset`; ABSENT means off, and an undeclared browser is off
 * and must be named (the existing device picker, asked of Layout) before the
 * switch can turn on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useDeviceSpeech } from './useDeviceSpeech';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../lib/api/captures';
import { publishCaptureDeviceId, DECLARE_DEVICE_EVENT, type DeclareDeviceDetail } from '../lib/captureDeviceId';
import type { CaptureDevice } from '../lib/types/capture';

let registry: CaptureDevice[] = [];
vi.mock('../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => registry),
  updateCaptureDeviceSettings: vi.fn(async () => registry[0]),
}));
const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));

const DEVICE = 'dev-laptop';
const device = (speech?: CaptureDevice['speech']): CaptureDevice => ({
  deviceId: DEVICE, name: 'Laptop', createdAt: '', lastSeenAt: '', ...(speech ? { speech } : {}),
});

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(() => useDeviceSpeech(), { wrapper });
}

/** Stand in for Layout: answer a declaration request with `answer`. */
function answerDeclarations(answer: string | null) {
  const onRequest = (e: Event) => {
    const detail = (e as CustomEvent<DeclareDeviceDetail>).detail;
    detail.handled = true;
    if (answer) publishCaptureDeviceId(answer);
    detail.answer = Promise.resolve(answer);
  };
  window.addEventListener(DECLARE_DEVICE_EVENT, onRequest);
  return () => window.removeEventListener(DECLARE_DEVICE_EVENT, onRequest);
}

beforeEach(() => {
  localStorage.clear();
  registry = [];
  vi.mocked(listCaptureDevices).mockClear();
  vi.mocked(updateCaptureDeviceSettings).mockClear();
  showToast.mockReset();
});
afterEach(() => { cleanup(); });

describe('useDeviceSpeech', () => {
  it('an undeclared browser is off and not declared', () => {
    const { result } = mount();
    expect(result.current.autoplay).toBe(false);
    expect(result.current.isDeclared).toBe(false);
  });

  it('a declared device with no speech block is OFF (absent = false)', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [device()];
    const { result } = mount();
    await waitFor(() => expect(listCaptureDevices).toHaveBeenCalled());
    expect(result.current.isDeclared).toBe(true);
    expect(result.current.autoplay).toBe(false);
  });

  it('reads speech.autoplay from THIS device only', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [
      { ...device(), deviceId: 'dev-other', name: 'Desk PC', speech: { autoplay: true } },
      device({ autoplay: false }),
    ];
    const first = mount();
    await waitFor(() => expect(listCaptureDevices).toHaveBeenCalled());
    expect(first.result.current.autoplay).toBe(false);
    cleanup();

    registry = [device({ autoplay: true })];
    const second = mount();
    await waitFor(() => expect(second.result.current.autoplay).toBe(true));
  });

  it('turning it on saves the speech block on this device, not output.autoplay', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [device()];
    const { result } = mount();
    await waitFor(() => expect(listCaptureDevices).toHaveBeenCalled());
    act(() => { result.current.update({ autoplay: true }); });
    await waitFor(() => expect(updateCaptureDeviceSettings).toHaveBeenCalledWith(DEVICE, { speech: { autoplay: true } }));
  });

  it('an undeclared browser asks for a name FIRST, then saves on the device it became', async () => {
    const stop = answerDeclarations(DEVICE);
    try {
      const { result } = mount();
      act(() => { result.current.update({ autoplay: true }); });
      await waitFor(() => expect(updateCaptureDeviceSettings).toHaveBeenCalledWith(DEVICE, { speech: { autoplay: true } }));
    } finally { stop(); }
  });

  it('a name prompt the owner abandons saves nothing', async () => {
    const stop = answerDeclarations(null);
    try {
      const { result } = mount();
      act(() => { result.current.update({ autoplay: true }); });
      await new Promise((r) => setTimeout(r, 20));
      expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
      expect(result.current.isDeclared).toBe(false);
    } finally { stop(); }
  });

  it('turning it OFF on an undeclared browser asks nothing (it is already off)', async () => {
    const asked = vi.fn();
    window.addEventListener(DECLARE_DEVICE_EVENT, asked);
    try {
      const { result } = mount();
      act(() => { result.current.update({ autoplay: false }); });
      await new Promise((r) => setTimeout(r, 20));
      expect(asked).not.toHaveBeenCalled();
      expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
    } finally { window.removeEventListener(DECLARE_DEVICE_EVENT, asked); }
  });

  it('a declaration that FAILS is reported, not read as abandoned', async () => {
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<DeclareDeviceDetail>).detail;
      detail.handled = true;
      detail.answer = Promise.reject(new Error('name_taken'));
    };
    window.addEventListener(DECLARE_DEVICE_EVENT, onRequest);
    try {
      const { result } = mount();
      act(() => { result.current.update({ autoplay: true }); });
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('name_taken')));
      expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
    } finally { window.removeEventListener(DECLARE_DEVICE_EVENT, onRequest); }
  });

  it('no shell to name the device: says so instead of silently doing nothing', async () => {
    const { result } = mount();
    act(() => { result.current.update({ autoplay: true }); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/name/i)));
    expect(updateCaptureDeviceSettings).not.toHaveBeenCalled();
  });
});
