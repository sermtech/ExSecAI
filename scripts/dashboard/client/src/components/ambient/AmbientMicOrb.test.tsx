// @vitest-environment jsdom
/**
 * The ambient surface's own microphone control.
 *
 * It is a FOURTH caller of `useWakeLease`, which is the sanctioned shape rather
 * than a shortcut: that hook's own header names the header pill, the settings
 * panel and the agent's self-disable path as its callers, "so the rule about
 * WHAT gets written -- this device's id, or null, never another device's -- has
 * one home". These tests pin that this control writes through that same home and
 * invents nothing of its own.
 *
 * The refusal case is the one that matters. The lease holds a DECLARED capture
 * device, so a browser that has never been named cannot hold it, and
 * `setListening` returns false rather than throwing. A switch that silently
 * stays off is what sent the owner hunting across three devices (2026-08-08), so
 * the surface has to SAY why.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import AmbientMicOrb from './AmbientMicOrb';
import { getVoiceConfig, updateVoiceConfig } from '../../lib/api/voice';
import { MIGRATION_MARKER } from '../../lib/voiceSettingsMigration';
import { defaultVoiceConfig } from '../../lib/voiceTestKit';
import { UNNAMED_DEVICE_REFUSAL } from '../../hooks/useWakeLease';

vi.mock('../../lib/api/voice', () => ({
  getVoiceConfig: vi.fn(),
  updateVoiceConfig: vi.fn(),
}));
vi.mock('../../lib/api/captures', () => ({ listCaptureDevices: vi.fn().mockResolvedValue([]) }));
// useVoiceConfig reports write failures through the toast, and there is no
// ToastProvider around a unit-mounted component.
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const THIS_DEVICE = 'dev-abc123';
const DEVICE_KEY = 'exsecai.capture.deviceId';

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

async function mount() {
  render(<AmbientMicOrb />, { wrapper });
  await waitFor(() => expect(vi.mocked(getVoiceConfig)).toHaveBeenCalled());
  return screen.getByRole('button');
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(MIGRATION_MARKER, '1');
  vi.mocked(getVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
  vi.mocked(updateVoiceConfig).mockReset().mockResolvedValue(defaultVoiceConfig());
});
afterEach(cleanup);

describe('AmbientMicOrb', () => {
  it('claims the lease with THIS device id when pressed while off', async () => {
    localStorage.setItem(DEVICE_KEY, THIS_DEVICE);
    const orb = await mount();
    expect(orb.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(orb);
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      wake: { listener: THIS_DEVICE },
    });
  });

  it('releases the lease to NOBODY when pressed while on -- never to another device', async () => {
    localStorage.setItem(DEVICE_KEY, THIS_DEVICE);
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...defaultVoiceConfig(),
      wake: { ...defaultVoiceConfig().wake, listener: THIS_DEVICE },
    });
    const orb = await mount();
    await waitFor(() => expect(orb.getAttribute('aria-pressed')).toBe('true'));

    fireEvent.click(orb);
    await waitFor(() => expect(vi.mocked(updateVoiceConfig)).toHaveBeenCalled());
    expect(vi.mocked(updateVoiceConfig).mock.calls[0][0]).toEqual({
      wake: { listener: null },
    });
  });

  it('SAYS WHY when this browser has never been named, and writes nothing', async () => {
    // No device id in storage: this browser cannot hold the lease at all.
    const orb = await mount();
    fireEvent.click(orb);

    expect((await screen.findByRole('alert')).textContent).toContain(UNNAMED_DEVICE_REFUSAL);
    expect(vi.mocked(updateVoiceConfig)).not.toHaveBeenCalled();
    expect(orb.getAttribute('aria-pressed')).toBe('false');
  });

  it('describes where the lease actually is, so the surface cannot imply it is here', async () => {
    localStorage.setItem(DEVICE_KEY, THIS_DEVICE);
    vi.mocked(getVoiceConfig).mockResolvedValue({
      ...defaultVoiceConfig(),
      wake: { ...defaultVoiceConfig().wake, listener: 'dev-someone-else' },
    });
    await mount();
    await waitFor(() =>
      expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('false'),
    );
    expect(screen.getByTestId('ambient-mic-description').textContent).toMatch(/listening on/i);
  });
});
