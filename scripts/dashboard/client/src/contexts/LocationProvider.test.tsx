// @vitest-environment jsdom
/**
 * ONE location state for the shell -- the property whose absence made the UI lie.
 *
 * `useLocationSharing` is a plain hook, so before this provider every caller got
 * its own `reading` and `failure`. The header pill called it, and so did the
 * chat send path. When the device refused a fix, the refusal was recorded in the
 * SEND path's copy, which nothing renders; the pill went on reading its own copy
 * and stayed green "Location ON". Months of turns went out carrying nothing
 * while the only status indicator in the app said it was working.
 *
 * So the test is not "the context exists". It is: a failure seen by the send
 * path must be visible to the thing the user is looking at.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { LocationProvider } from './LocationProvider';
import { useSharedLocation } from '../hooks/useSharedLocation';
import { fetchSettings, updateSettings } from '../lib/api';
import type { TurnLocation } from '../lib/geolocation';

vi.mock('../lib/api', () => ({
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
  postLocation: vi.fn().mockResolvedValue({ ok: true }),
}));

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <LocationProvider>{children}</LocationProvider>
    </QueryClientProvider>
  );
}

/** Stands in for LocationToggle: renders what the pill renders. */
function PillProbe() {
  const { enabled, failure } = useSharedLocation();
  return <div data-testid="pill">{enabled ? (failure ? `degraded:${failure}` : 'on') : 'off'}</div>;
}

/** Stands in for the chat socket: the thing that actually sends a turn. */
function SendProbe({ onOutcome }: { onOutcome: (r: TurnLocation) => void }) {
  const { locationForTurn } = useSharedLocation();
  return (
    <button data-testid="send" onClick={() => { void locationForTurn().then(onOutcome); }}>
      send
    </button>
  );
}

beforeEach(() => {
  vi.mocked(fetchSettings).mockReset();
  vi.mocked(updateSettings).mockReset();
  vi.mocked(fetchSettings).mockResolvedValue({ location_enabled: true } as never);
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});

// This project does not enable testing-library's automatic cleanup, so an
// un-unmounted tree leaves a second pill in the document and every later query
// fails as ambiguous.
afterEach(cleanup);

describe('one location state for the shell', () => {
  it('shows the send path\'s failure on the pill', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_ok: unknown, fail: (e: unknown) => void) =>
          fail({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 }),
      },
    });
    const outcomes: TurnLocation[] = [];
    render(wrap(<><PillProbe /><SendProbe onOutcome={(r) => outcomes.push(r)} /></>));

    await waitFor(() => expect(screen.getByTestId('pill').textContent).toBe('on'));
    await act(async () => { screen.getByTestId('send').click(); });

    expect(outcomes[0]).toEqual({ status: 'failed', reason: 'denied' });
    // THE POINT: the same refusal the turn hit is what the user now sees.
    await waitFor(() => expect(screen.getByTestId('pill').textContent).toBe('degraded:denied'));
  });

  it('shares the warm fix, so a second turn does not re-ask the device', async () => {
    let calls = 0;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (ok: (p: unknown) => void) => {
          calls++;
          ok({ coords: { latitude: 1, longitude: 2, accuracy: 9 }, timestamp: Date.now() });
        },
      },
    });
    const outcomes: TurnLocation[] = [];
    render(wrap(<><PillProbe /><SendProbe onOutcome={(r) => outcomes.push(r)} /></>));
    await waitFor(() => expect(screen.getByTestId('pill').textContent).toBe('on'));

    await act(async () => { screen.getByTestId('send').click(); });
    await act(async () => { screen.getByTestId('send').click(); });

    expect(outcomes).toHaveLength(2);
    expect(outcomes[1]).toEqual(outcomes[0]);
    // A fresh fix is kept and reused within GEO_MAX_AGE_MS. With a copy per
    // caller this was 2 -- every turn paid a cold lock, which on a phone is
    // seconds and can time out into sending nothing at all.
    expect(calls).toBe(1);
  });

  it('sends nothing, and reports nothing, while sharing is off', async () => {
    vi.mocked(fetchSettings).mockResolvedValue({ location_enabled: false } as never);
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: () => { throw new Error('must not be asked'); } },
    });
    const outcomes: TurnLocation[] = [];
    render(wrap(<><PillProbe /><SendProbe onOutcome={(r) => outcomes.push(r)} /></>));
    await waitFor(() => expect(screen.getByTestId('pill').textContent).toBe('off'));

    await act(async () => { screen.getByTestId('send').click(); });
    expect(outcomes[0]).toEqual({ status: 'off' });
  });
});

describe('useSharedLocation outside the provider', () => {
  it('throws rather than quietly creating a second copy', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(<PillProbe />)).toThrow(/LocationProvider/);
    } finally {
      quiet.mockRestore();
    }
  });
});
