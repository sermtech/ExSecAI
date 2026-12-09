// @vitest-environment jsdom
/**
 * HeadsetButtonSettings -- the per-device card for the browser headset button.
 * It saves through the capture-device settings call (never localStorage) and
 * shows the live event log the owner proves the iPhone with.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import HeadsetButtonSettings from './HeadsetButtonSettings';
import { listCaptureDevices, updateCaptureDeviceSettings } from '../../lib/api/captures';
import { publishCaptureDeviceId } from '../../lib/captureDeviceId';
import type { CaptureDevice } from '../../lib/types/capture';
import { useHeadsetButton, resetHeadsetButtonForTest } from '../../hooks/useHeadsetButton';
import { resetHeadsetTargetsForTest } from '../../lib/headsetTarget';

let registry: CaptureDevice[] = [];
vi.mock('../../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => registry),
  updateCaptureDeviceSettings: vi.fn(async () => registry[0]),
}));
const showToast = vi.fn();
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));

const DEVICE = 'dev-phone';
const device = (headset?: CaptureDevice['headset']): CaptureDevice => ({
  deviceId: DEVICE, name: 'iPhone', createdAt: '', lastSeenAt: '', ...(headset ? { headset } : {}),
});

/** The card plus the Layout hook, as in the app. */
function Harness() {
  useHeadsetButton();
  return <HeadsetButtonSettings />;
}

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<Harness />, { wrapper });
}

beforeEach(() => {
  localStorage.clear();
  registry = [];
  vi.mocked(listCaptureDevices).mockClear();
  vi.mocked(updateCaptureDeviceSettings).mockClear();
  showToast.mockReset();
});

afterEach(() => {
  cleanup();
  resetHeadsetButtonForTest();
  resetHeadsetTargetsForTest();
});

describe('HeadsetButtonSettings', () => {
  it('an unnamed browser cannot switch it on and is told how to name itself', () => {
    renderCard();
    expect(screen.getByRole('checkbox', { name: /headset button/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/has not been named yet/)).toBeTruthy();
  });

  it('saves enabled through the device settings call', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [device()];
    renderCard();
    await waitFor(() => expect(listCaptureDevices).toHaveBeenCalled());
    const box = screen.getByRole('checkbox', { name: /headset button/i });
    await waitFor(() => expect(box.hasAttribute('disabled')).toBe(false));
    fireEvent.click(box);
    await waitFor(() => expect(updateCaptureDeviceSettings).toHaveBeenCalledWith(DEVICE, { headset: { enabled: true } }));
  });

  it('saves the output through the device settings call', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [device({ enabled: true, output: 'composer' })];
    renderCard();
    const send = await screen.findByRole('button', { name: 'Insert and send' });
    await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(updateCaptureDeviceSettings).toHaveBeenCalledWith(DEVICE, { headset: { output: 'composer_send' } }));
  });

  it('shows the live event log', async () => {
    publishCaptureDeviceId(DEVICE);
    registry = [device({ enabled: true, output: 'composer' })];
    renderCard();
    const arm = await screen.findByRole('button', { name: /^Arm/ });
    await waitFor(() => expect(arm.hasAttribute('disabled')).toBe(false));
    expect(screen.getByText(/No button events yet/)).toBeTruthy();
    // jsdom has no Media Session: arming fails, and the failure is in the log.
    await act(async () => { fireEvent.click(arm); });
    expect(await screen.findByText('arm_failed')).toBeTruthy();
    expect(screen.getByText(/Media Session/)).toBeTruthy();
    // A key press with no composer registered.
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause' })); });
    expect(await screen.findByText('keydown')).toBeTruthy();
    expect(screen.getByText('no_target')).toBeTruthy();
  });
});
