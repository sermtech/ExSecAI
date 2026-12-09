// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  publishLastViewedTerminal, getLastViewedTerminal,
  publishDisplayedTerminal, getDisplayedTerminal,
} from './terminalVoiceTarget';

describe('terminalVoiceTarget stores', () => {
  afterEach(() => {
    publishLastViewedTerminal(null);
    publishDisplayedTerminal(null);
  });

  it('holds the last-viewed terminal id', () => {
    expect(getLastViewedTerminal()).toBeNull();
    publishLastViewedTerminal('t-1');
    expect(getLastViewedTerminal()).toBe('t-1');
    publishLastViewedTerminal(null);
    expect(getLastViewedTerminal()).toBeNull();
  });

  it('holds the displayed terminal, with an empty tab as { id: null }', () => {
    expect(getDisplayedTerminal()).toBeNull();
    publishDisplayedTerminal({ id: 't-2', projectId: 'p1' });
    expect(getDisplayedTerminal()).toEqual({ id: 't-2', projectId: 'p1' });
    publishDisplayedTerminal({ id: null, projectId: 'general' });
    expect(getDisplayedTerminal()).toEqual({ id: null, projectId: 'general' });
    publishDisplayedTerminal(null);
    expect(getDisplayedTerminal()).toBeNull();
  });
});

describe('terminal-feed publishes lastViewedSessionId', () => {
  class FakeSocket {
    static last: FakeSocket;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    send = vi.fn();
    close = vi.fn();
    constructor() { FakeSocket.last = this; }
  }

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ sessions: [], voiceTargetSessionId: null, lastViewedSessionId: 'seed-1' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function feed() {
    const { renderHook } = await import('@testing-library/react');
    const store = await import('./terminalVoiceTarget');
    const { useTerminalFeed } = await import('../components/terminals/terminal-feed');
    const hook = renderHook(() => useTerminalFeed());
    return { store, hook };
  }

  it('seeds from the REST read and follows each broadcast that carries it', async () => {
    const { store, hook } = await feed();
    await vi.waitFor(() => expect(store.getLastViewedTerminal()).toBe('seed-1'));
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'sessions-updated', sessions: [], lastViewedSessionId: 'v-2', voiceTargetSessionId: null }) });
    expect(store.getLastViewedTerminal()).toBe('v-2');
    // A message without the field says nothing about it.
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'sessions-updated', sessions: [] }) });
    expect(store.getLastViewedTerminal()).toBe('v-2');
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'sessions-updated', sessions: [], lastViewedSessionId: null }) });
    expect(store.getLastViewedTerminal()).toBeNull();
    hook.unmount();
  });
});

describe('getTerminalVoiceRead', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  async function urlFor(sessionId?: string) {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ ok: true, sessionId: 's', name: 'n', text: '' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { getTerminalVoiceRead } = await import('./api/terminal');
    await getTerminalVoiceRead(sessionId);
    return String((fetchMock.mock.calls[0] as unknown[])[0]);
  }

  it('appends ?sessionId= (encoded) only when given', async () => {
    expect(await urlFor()).toMatch(/\/terminal\/voice-read$/);
    expect(await urlFor('a b/c')).toMatch(/\/terminal\/voice-read\?sessionId=a%20b%2Fc$/);
  });
});
