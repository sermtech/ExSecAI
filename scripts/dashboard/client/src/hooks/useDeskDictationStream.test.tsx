// @vitest-environment jsdom
/**
 * Desk dictation starts in some OTHER Windows app (a hotkey held over Notepad),
 * while the agent's reply plays in THIS browser. The key-down is the moment the
 * mic opens, so the reply must stop then -- the settings panel's 3 s poll cannot
 * do that, a pushed `recording` can (owner, 2026-10-18).
 *
 * What is pinned: it takes the topic the SERVER registers, it stops EVERY
 * surface exactly once per transition INTO `recording`, and nothing else the
 * helper reports stops anything. Everything a hub subscriber already had
 * (one connection, provider-or-throw) is inherited from `useSSESnapshot`.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useDeskDictationStream } from './useDeskDictationStream';
import { StreamHubContext } from '../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../lib/stream-hub-client';
import { ALL_TTS_SOURCES, subscribeSpeechStop, type TtsEventSource } from '../lib/tts-event-source';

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

const released: Array<() => void> = [];
afterEach(() => { for (const release of released.splice(0)) release(); });

function setup() {
  const { client, handlers } = makeHub();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StreamHubContext.Provider value={client}>{children}</StreamHubContext.Provider>
  );
  const previewComposer = vi.fn();
  const view = renderHook((p: { viewKey: string }) => useDeskDictationStream(previewComposer, p.viewKey),
    { wrapper, initialProps: { viewKey: 'main' } });
  const stops: Array<{ source: TtsEventSource; reason: string }> = [];
  const unsubscribes = ALL_TTS_SOURCES.map((source) =>
    subscribeSpeechStop(source, (reason) => stops.push({ source, reason })));
  released.push(() => { for (const u of unsubscribes) u(); view.unmount(); });
  const push = (state: string, partial?: { text: string; sends: boolean } | null) =>
    act(() => { handlers.get('desk-dictation')!({ state, detail: '', partial }); });
  return { handlers, stops, push, previewComposer, rerender: view.rerender };
}

describe('useDeskDictationStream', () => {
  it('subscribes to the desk-dictation topic the server registers', () => {
    const { handlers } = setup();
    expect(handlers.has('desk-dictation')).toBe(true);
  });

  it('stops every surface, once, when the helper starts recording', () => {
    const { stops, push } = setup();
    push('armed');
    expect(stops).toEqual([]);
    push('recording');
    expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
    expect(stops.every((s) => s.reason === 'desk dictation')).toBe(true);
    // The same snapshot again (a re-send on reconnect) is not a second key-down.
    push('recording');
    expect(stops).toHaveLength(ALL_TTS_SOURCES.length);
  });

  it('stops nothing on the states that follow, and again on the next dictation', () => {
    const { stops, push } = setup();
    push('recording');
    stops.length = 0;
    push('processing');
    push('armed');
    expect(stops).toEqual([]);
    push('recording');
    expect(stops).toHaveLength(ALL_TTS_SOURCES.length);
  });

  it('a page that opens mid-dictation stops on its FIRST snapshot too', () => {
    // A late joiner is handed the current snapshot. `recording` there means the
    // desk microphone is already open in the room, so anything this page is
    // playing is being captured right now; the stop is a no-op when it is quiet.
    const { stops, push } = setup();
    push('recording');
    expect(stops).toHaveLength(ALL_TTS_SOURCES.length);
  });
});

// The live words of a desk capture bound for the composer
// (docs/plans/2026-10-29-live-preview-everywhere.md).
describe('useDeskDictationStream: the live preview', () => {
  const setVisibility = (v: DocumentVisibilityState) =>
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  afterEach(() => setVisibility('visible'));

  it('forwards the partial to the composer on screen, and its clearing', () => {
    const { push, previewComposer } = setup();
    push('recording', { text: 'hello there', sends: false });
    expect(previewComposer).toHaveBeenLastCalledWith({ text: 'hello there', sends: false });
    push('recording', { text: 'hello there friend', sends: true });
    expect(previewComposer).toHaveBeenLastCalledWith({ text: 'hello there friend', sends: true });
    push('processing', null);
    expect(previewComposer).toHaveBeenLastCalledWith(null);
  });

  it('an older server without the field clears rather than guessing', () => {
    const { push, previewComposer } = setup();
    push('recording', { text: 'words', sends: false });
    push('recording');
    expect(previewComposer).toHaveBeenLastCalledWith(null);
  });

  it('a hidden tab draws nothing', () => {
    setVisibility('hidden');
    const { push, previewComposer } = setup();
    push('recording', { text: 'words', sends: false });
    expect(previewComposer).not.toHaveBeenCalledWith({ text: 'words', sends: false });
  });
});

describe('useDeskDictationStream: the preview follows the view (review, 2026-10-29)', () => {
  it('re-publishes the same words when the chat on screen changes', () => {
    const { push, previewComposer, rerender } = setup();
    push('recording', { text: 'words', sends: false });
    const calls = previewComposer.mock.calls.length;
    rerender({ viewKey: 'fw-work' });
    expect(previewComposer.mock.calls.length).toBe(calls + 1);
    expect(previewComposer).toHaveBeenLastCalledWith({ text: 'words', sends: false });
  });
});

describe('useDeskDictationStream: a tab brought forward (verifier, 2026-10-29)', () => {
  const setVisibility = (v: DocumentVisibilityState) =>
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  afterEach(() => setVisibility('visible'));

  it('shows the current words when it becomes visible, without waiting for the next word', () => {
    setVisibility('hidden');
    const { push, previewComposer } = setup();
    push('recording', { text: 'words so far', sends: false });
    expect(previewComposer).not.toHaveBeenCalledWith({ text: 'words so far', sends: false });
    act(() => {
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(previewComposer).toHaveBeenLastCalledWith({ text: 'words so far', sends: false });
  });
});
