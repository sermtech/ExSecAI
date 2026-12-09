// @vitest-environment jsdom
/**
 * The resolution rule for the wake settings in force on THIS device.
 *
 * Two different shapes live here on purpose:
 *
 *  - THE SWITCH IS A LEASE. `voice.json` names the ONE device that listens
 *    (`wake.listener`), and this device is armed if and only if that name is its
 *    own. It used to be a per-device boolean over a shared seed, which meant two
 *    devices could both be armed -- and on 2026-08-18 two of them opened a turn
 *    62 ms apart and destroyed each other's transcripts.
 *  - INTERRUPT AND QUICK RE-ARM ARE SEEDS PLUS OVERRIDES, because more than one
 *    device may legitimately hold an answer: what is safe depends on the room.
 *
 * And the panel must be able to say which value is in force, because a toggle
 * that shows one thing while the wake agent obeys another is the divergence
 * Phase 4c spent a whole phase removing.
 *
 * WHERE THE OVERRIDE LIVES (changed 2026-08-20). It was `localStorage`, which is
 * per ORIGIN -- and this app answers on four of them, so ONE laptop held four
 * copies of one setting. It is now a `wake` block on the server's declared
 * capture-device registry, beside the recorder's audio chain, keyed on the same
 * device id the lease names. The RULE is unchanged and still lives only here.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useWakeTuning } from './useWakeTuning';
import { publishCaptureDeviceId } from '../lib/captureDeviceId';
import type { CaptureDevice } from '../lib/types/capture';

/** The shared half comes from the server config; the hook under test only cares
 *  about the `wake` section. */
let sharedWake = {
  listener: null as string | null, threshold: 0.5, bargeIn: false, quickRearm: true,
};

vi.mock('./useVoiceConfig', () => ({
  useVoiceConfig: () => ({
    config: { wake: sharedWake },
    update: vi.fn(),
    isLoading: false,
  }),
}));

/** The device registry, as the server would serve it. */
let registry: CaptureDevice[] = [];
vi.mock('../lib/api/captures', () => ({
  listCaptureDevices: vi.fn(async () => registry),
  updateCaptureDeviceSettings: vi.fn(async () => registry[0]),
}));

const THIS_DEVICE = 'dev-desktop';

function device(wake?: Record<string, boolean>): CaptureDevice {
  return {
    deviceId: THIS_DEVICE, name: 'Desk PC',
    createdAt: '', lastSeenAt: '', wake,
  };
}

let qc: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** Put the registry in the cache the way a completed fetch does, so a read is
 *  settled on the first render and the resolution rule is what is under test.
 *  `staleTime: Infinity` below keeps a mount refetch from racing this. */
function seedRegistry(devices: CaptureDevice[]) {
  registry = devices;
  qc.setQueryData(['capture-devices'], devices);
}

const render = () => renderHook(() => useWakeTuning(), { wrapper });

beforeEach(() => {
  localStorage.clear();
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  registry = [];
  sharedWake = { listener: null, threshold: 0.5, bargeIn: false, quickRearm: true };
});

describe('the wake lease', () => {
  it('arms this device when the lease names it', () => {
    publishCaptureDeviceId(THIS_DEVICE);
    sharedWake = { ...sharedWake, listener: THIS_DEVICE };

    const { result } = render();

    expect(result.current.enabled).toBe(true);
    expect(result.current.listener).toBe(THIS_DEVICE);
  });

  it('does NOT arm this device when the lease names another one', () => {
    // The whole fix. Before this the desktop and the phone could both be armed,
    // and their turns preempted each other on the server's single STT stream.
    publishCaptureDeviceId(THIS_DEVICE);
    sharedWake = { ...sharedWake, listener: 'dev-phone' };

    const { result } = render();

    expect(result.current.enabled).toBe(false);
    expect(result.current.listener).toBe('dev-phone');
  });

  it('arms nobody when the lease is empty', () => {
    publishCaptureDeviceId(THIS_DEVICE);
    const { result } = render();
    expect(result.current.enabled).toBe(false);
    expect(result.current.listener).toBe(null);
  });

  it('can never arm a device that has not been named', () => {
    // A browser that never declared a capture device has no id to compare, so it
    // cannot be the listener -- and it must not fall back to "yes". The UI needs
    // to be able to explain that, so the id is reported rather than implied.
    sharedWake = { ...sharedWake, listener: 'dev-phone' };
    const { result } = render();

    expect(result.current.deviceId).toBe(null);
    expect(result.current.enabled).toBe(false);
  });

  it('an undeclared device is not armed by an empty lease either', () => {
    // null === null must not read as "this device is the listener".
    const { result } = render();
    expect(result.current.deviceId).toBe(null);
    expect(result.current.listener).toBe(null);
    expect(result.current.enabled).toBe(false);
  });

  it('follows the lease moving to this device without a remount', () => {
    // The live session and the settings panel are separate components, and the
    // lease also moves because ANOTHER device claimed it. Both have to be seen.
    publishCaptureDeviceId(THIS_DEVICE);
    const { result, rerender } = render();
    expect(result.current.enabled).toBe(false);

    sharedWake = { ...sharedWake, listener: THIS_DEVICE };
    rerender();

    expect(result.current.enabled).toBe(true);
  });

  it('notices this device being NAMED during the session', () => {
    // The capture device id is declared on the first tap, mid-session. Reading it
    // once at mount would leave the hook comparing against null forever.
    sharedWake = { ...sharedWake, listener: THIS_DEVICE };
    const { result } = render();
    expect(result.current.enabled).toBe(false);

    act(() => { publishCaptureDeviceId(THIS_DEVICE); });

    expect(result.current.enabled).toBe(true);
  });
});

describe('the two per-device tuning fields', () => {
  beforeEach(() => { publishCaptureDeviceId(THIS_DEVICE); });

  it('uses the shared value when this device has no override', () => {
    seedRegistry([device()]);
    const { result } = render();

    expect(result.current.bargeIn).toBe(false);
    expect(result.current.quickRearm).toBe(true);
    expect(result.current.bargeInIsDeviceValue).toBe(false);
    expect(result.current.quickRearmIsDeviceValue).toBe(false);
  });

  it('prefers this device over the shared value, per field', () => {
    seedRegistry([device({ bargeIn: true })]);
    const { result } = render();

    expect(result.current.bargeIn).toBe(true);
    expect(result.current.bargeInIsDeviceValue).toBe(true);
    // The other field is untouched and still shared.
    expect(result.current.quickRearm).toBe(true);
    expect(result.current.quickRearmIsDeviceValue).toBe(false);
  });

  it('an override of FALSE still wins -- it is a value, not an absence', () => {
    // The bug this pins: `override || shared` would silently ignore turning
    // quick re-arm OFF on a device, since the shared default is true.
    seedRegistry([device({ quickRearm: false })]);
    const { result } = render();

    expect(result.current.quickRearm).toBe(false);
    expect(result.current.quickRearmIsDeviceValue).toBe(true);
  });

  it('goes back to the shared value when the override is cleared', async () => {
    seedRegistry([device({ quickRearm: false })]);
    const { result } = render();
    expect(result.current.quickRearm).toBe(false);

    // What clearing looks like on the wire: the key is gone from the record the
    // server sends back.
    act(() => { seedRegistry([device({})]); });

    await waitFor(() => expect(result.current.quickRearm).toBe(true));
    expect(result.current.quickRearmIsDeviceValue).toBe(false);
  });

  it('reads the override of THIS device, never another one', () => {
    // The reason the override moved onto the registry at all: it is keyed on the
    // declared device, so the phone's answer cannot leak onto the desktop.
    seedRegistry([
      { deviceId: 'dev-phone', name: 'iPhone', createdAt: '', lastSeenAt: '',
        wake: { bargeIn: true, quickRearm: false } },
      device(),
    ]);
    const { result } = render();

    expect(result.current.bargeIn).toBe(false);
    expect(result.current.quickRearm).toBe(true);
    expect(result.current.bargeInIsDeviceValue).toBe(false);
  });

  it('an UNDECLARED browser has no overrides and uses the shared values', () => {
    // It must not crash and must not demand a device: a browser that has never
    // named itself simply inherits.
    localStorage.clear();
    seedRegistry([device({ bargeIn: true, quickRearm: false })]);
    const { result } = renderHook(() => useWakeTuning(), { wrapper });

    expect(result.current.deviceId).toBe(null);
    expect(result.current.bargeIn).toBe(false);
    expect(result.current.quickRearm).toBe(true);
    expect(result.current.bargeInIsDeviceValue).toBe(false);
  });

  it('reaches a LIVE consumer without a remount', async () => {
    // The wake session and the settings panel are separate components. A change
    // in the panel has to be seen by the running session, which is what the
    // shared query cache does here.
    seedRegistry([device()]);
    const session = render();
    const panel = render();

    act(() => { seedRegistry([device({ bargeIn: true })]); });

    await waitFor(() => expect(panel.result.current.bargeIn).toBe(true));
    expect(session.result.current.bargeIn).toBe(true);
  });
});
