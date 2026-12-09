// @vitest-environment jsdom
/**
 * useTerminal against the project-terminals contract: a view attaches to a
 * terminal the SERVER made (by its id, nothing else), and an attach to a
 * STOPPED terminal is answered `terminal_stopped` -- which spawns nothing and
 * must say so instead of printing "[Error: undefined]".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const term = vi.hoisted(() => ({ written: [] as string[] }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 120; rows = 30;
    options: Record<string, unknown> = {};
    unicode = { activeVersion: '' };
    buffer = { active: { type: 'normal' } };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onData() {}
    clear() {}
    write(s: string) { term.written.push(s); }
    refresh() {}
    dispose() {}
    hasSelection() { return false; }
    scrollLines() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }));
vi.mock('@xterm/addon-clipboard', () => ({ ClipboardAddon: class {} }));
vi.mock('@fontsource/jetbrains-mono/400.css', () => ({}));
vi.mock('@fontsource/jetbrains-mono/700.css', () => ({}));

const socket = vi.hoisted(() => ({
  onMessage: null as ((msg: Record<string, unknown>) => void) | null,
  onOpen: null as ((ws: WebSocket) => void) | null,
}));
vi.mock('./useWebSocketBase', () => ({
  useWebSocketBase: (o: { onMessage: (m: Record<string, unknown>) => void; onOpen: (ws: WebSocket) => void }) => {
    socket.onMessage = o.onMessage;
    socket.onOpen = o.onOpen;
    return { isConnected: true, wsRef: { current: null } };
  },
}));

class StubResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver;

import { useTerminal } from './useTerminal';

function mountVisible() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const ref = { current: el };
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 0; });
  return renderHook(() => useTerminal(ref, true, 'term-1', 13));
}

beforeEach(() => {
  term.written.length = 0;
  socket.onMessage = null;
  socket.onOpen = null;
});

describe('useTerminal', () => {
  it('attaches to the terminal by its server id and names nothing else', () => {
    mountVisible();
    const sent: string[] = [];
    act(() => socket.onOpen?.({ send: (s: string) => sent.push(s) } as unknown as WebSocket));
    expect(JSON.parse(sent[0])).toEqual({ type: 'attach', sessionId: 'term-1', cols: 120, rows: 30 });
  });

  it('a stopped terminal says it is stopped, not "[Error: undefined]"', () => {
    mountVisible();
    act(() => socket.onMessage?.({ type: 'error', code: 'terminal_stopped', sessionId: 'term-1' }));
    const out = term.written.join('');
    expect(out).toMatch(/stopped/i);
    expect(out).not.toMatch(/undefined/);
  });

  it('carries no idle-TTL: the idle kill is gone', () => {
    const { result } = mountVisible();
    expect('idleTtlMs' in result.current).toBe(false);
  });
});
