// @vitest-environment jsdom
/**
 * A desk transcript bound for the dashboard composer (output `composer` /
 * `composer_send`, docs/plans/2026-10-21-headset-button.md) is pushed to EVERY
 * open tab, and must land in exactly ONE. The server decides which by the first
 * claim; this hook decides WHEN a tab claims (the tab the owner is looking at
 * first) and what the winner does with the text.
 *
 * What is pinned: the topic the server registers, the claim delay per
 * focus/visibility, at-most-once per id across replayed snapshots, a lost claim
 * doing nothing, each output's action and settle outcome, a failure settled
 * loudly, and no claim after unmount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useDeskDeliveryStream } from './useDeskDeliveryStream';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import {
  claimDeskDelivery, settleDeskDelivery, type DeskDelivery,
} from '../lib/api/voice';

vi.mock('../lib/api/voice', () => ({
  claimDeskDelivery: vi.fn(),
  settleDeskDelivery: vi.fn(),
}));

/** The hub, doubled at the seam every snapshot hook already uses. */
function makeHub() {
  const handlers = new Map<string, (snapshot: unknown) => void>();
  const client = {
    subscribe: (topic: string, handler: (snapshot: unknown) => void) => {
      handlers.set(topic, handler);
      return () => handlers.delete(topic);
    },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
  return { client, handlers };
}

function delivery(over: Partial<DeskDelivery> = {}): DeskDelivery {
  return { id: 'd1', text: 'hello there', output: 'composer', createdAt: 1, ...over };
}

let visibility: DocumentVisibilityState = 'visible';
let focused = true;

function setup(over: { seed?: boolean; send?: boolean } = {}) {
  const { client, handlers } = makeHub();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>
  );
  const deps = {
    seedComposer: vi.fn((_text: string) => over.seed ?? true),
    sendToChat: vi.fn((_text: string) => over.send ?? true),
    openPanel: vi.fn(),
  };
  const view = renderHook(() => useDeskDeliveryStream(deps), { wrapper });
  const push = (pending: DeskDelivery[]) =>
    act(() => { handlers.get('desk-delivery')!({ pending }); });
  return { handlers, deps, push, view };
}

/** Run timers and the claim/settle promise chain they start. */
async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  focused = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.mocked(claimDeskDelivery).mockReset().mockImplementation(async (id) => delivery({ id }));
  vi.mocked(settleDeskDelivery).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useDeskDeliveryStream', () => {
  it('subscribes to the desk-delivery topic the server registers', () => {
    const { handlers } = setup();
    expect(handlers.has('desk-delivery')).toBe(true);
  });

  it('a focused visible tab claims at once and seeds the composer', async () => {
    const { deps, push } = setup();
    push([delivery()]);
    await advance(0);
    expect(claimDeskDelivery).toHaveBeenCalledWith('d1', expect.objectContaining({ visibility: 'visible', focused: true }));
    expect(deps.seedComposer).toHaveBeenCalledWith('hello there');
    expect(deps.openPanel).toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(settleDeskDelivery).toHaveBeenCalledWith('d1', 'seeded');
  });

  it('a visible but unfocused tab waits 250 ms', async () => {
    focused = false;
    const { push } = setup();
    push([delivery()]);
    await advance(249);
    expect(claimDeskDelivery).not.toHaveBeenCalled();
    await advance(1);
    expect(claimDeskDelivery).toHaveBeenCalledWith('d1', expect.objectContaining({ visibility: 'visible', focused: false }));
  });

  it('a hidden tab waits 1000 ms', async () => {
    visibility = 'hidden';
    focused = false;
    const { push } = setup();
    push([delivery()]);
    await advance(999);
    expect(claimDeskDelivery).not.toHaveBeenCalled();
    await advance(1);
    expect(claimDeskDelivery).toHaveBeenCalledWith('d1', expect.objectContaining({ visibility: 'hidden' }));
  });

  it('a lost claim does nothing and settles nothing', async () => {
    vi.mocked(claimDeskDelivery).mockResolvedValue(null);
    const { deps, push } = setup();
    push([delivery()]);
    await advance(0);
    expect(deps.seedComposer).not.toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(settleDeskDelivery).not.toHaveBeenCalled();
  });

  it('claims each id at most once, though the hub replays the snapshot', async () => {
    const { push } = setup();
    push([delivery()]);
    await advance(0);
    push([delivery()]);
    push([delivery(), delivery({ id: 'd2' })]);
    await advance(0);
    expect(vi.mocked(claimDeskDelivery).mock.calls.map((c) => c[0])).toEqual(['d1', 'd2']);
  });

  it('claims with the same tab id for the life of the tab', async () => {
    const { push } = setup();
    push([delivery(), delivery({ id: 'd2' })]);
    await advance(0);
    const tabs = vi.mocked(claimDeskDelivery).mock.calls.map((c) => c[1].tab);
    expect(tabs[0]).toMatch(/\S/);
    expect(tabs[1]).toBe(tabs[0]);
  });

  it('composer_send sends to the chat on screen and settles sent', async () => {
    vi.mocked(claimDeskDelivery).mockResolvedValue(delivery({ output: 'composer_send' }));
    const { deps, push } = setup();
    push([delivery({ output: 'composer_send' })]);
    await advance(0);
    expect(deps.sendToChat).toHaveBeenCalledWith('hello there');
    expect(deps.seedComposer).not.toHaveBeenCalled();
    expect(settleDeskDelivery).toHaveBeenCalledWith('d1', 'sent');
  });

  it('composer_send with no chat on screen seeds instead and says why', async () => {
    vi.mocked(claimDeskDelivery).mockResolvedValue(delivery({ output: 'composer_send' }));
    const { deps, push } = setup({ send: false });
    push([delivery({ output: 'composer_send' })]);
    await advance(0);
    expect(deps.seedComposer).toHaveBeenCalledWith('hello there');
    expect(deps.openPanel).toHaveBeenCalled();
    expect(settleDeskDelivery).toHaveBeenCalledWith('d1', 'seeded', expect.stringMatching(/send/i));
  });

  it('a composer that refuses the text settles failed', async () => {
    const { push } = setup({ seed: false });
    push([delivery()]);
    await advance(0);
    expect(settleDeskDelivery).toHaveBeenCalledWith('d1', 'failed', expect.any(String));
  });

  it('a thrown error settles failed with its message and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deps, push } = setup();
    deps.seedComposer.mockImplementation(() => { throw new Error('composer exploded'); });
    push([delivery()]);
    await advance(0);
    expect(settleDeskDelivery).toHaveBeenCalledWith('d1', 'failed', 'composer exploded');
    expect(error).toHaveBeenCalled();
  });

  it('a failed claim request is logged, not swallowed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(claimDeskDelivery).mockRejectedValue(new Error('500: boom'));
    const { deps, push } = setup();
    push([delivery()]);
    await advance(0);
    expect(deps.seedComposer).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });

  it('an unmounted tab never claims', async () => {
    visibility = 'hidden';
    const { push, view } = setup();
    push([delivery()]);
    view.unmount();
    await advance(1000);
    expect(claimDeskDelivery).not.toHaveBeenCalled();
  });
});
