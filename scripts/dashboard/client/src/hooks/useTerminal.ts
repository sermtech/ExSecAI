import { useEffect, useRef, useCallback, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { ClipboardAddon } from '@xterm/addon-clipboard';
// Bundle the font so the terminal renders with a real monospace everywhere --
// including phones that don't have JetBrains Mono installed (the old setup fell
// back to ugly system monospace there).
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import { useWebSocketBase } from './useWebSocketBase';

const DEFAULT_FONT_SIZE = 13;

export type TerminalConnectionState = 'connecting' | 'connected' | 'reconnecting';

export interface ResumedInfo {
  bytes: number;
}

interface UseTerminalReturn {
  isConnected: boolean;
  /** Derived connection state machine for UI surfacing. */
  connectionState: TerminalConnectionState;
  /** Set once when a reconnect replays scrollback; consume + clear with clearResumedInfo. */
  resumedInfo: ResumedInfo | null;
  /** Clear the one-shot resumed-info signal after showing a toast. */
  clearResumedInfo: () => void;
  /** Send raw bytes into the PTY (used by the mobile accessory bar). */
  sendInput: (data: string) => void;
  /** Clear the visible scrollback (does not touch the PTY). */
  clear: () => void;
}

/**
 * One xterm attached to ONE server terminal. The server made the terminal (its
 * shell, its directory, its id) before this view existed, so attaching names
 * the id and nothing else; an attach to a STOPPED terminal is refused with
 * `terminal_stopped` and spawns nothing.
 */
export function useTerminal(
  containerRef: React.RefObject<HTMLDivElement | null>,
  isVisible: boolean,
  /** The server terminal to attach to. */
  terminalId: string,
  /** Font size in px (defaults to 13); changes re-fit the viewport live. */
  fontSize?: number,
): UseTerminalReturn {
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const initializedRef = useRef(false);
  const touchHandlersRef = useRef<{
    el: HTMLDivElement;
    start: (e: TouchEvent) => void;
    move: (e: TouchEvent) => void;
    end: () => void;
  } | null>(null);
  const [wsEnabled, setWsEnabled] = useState(false);
  // Track whether we've sent the attach message for this WS connection
  const attachedRef = useRef(false);
  // Has the server sent a `connected` ack at any point in this hook's lifetime?
  const hasEverConnectedRef = useRef(false);
  const [hasEverConnected, setHasEverConnected] = useState(false);
  const [resumedInfo, setResumedInfo] = useState<ResumedInfo | null>(null);
  // Use a ref so callbacks always see the latest value without being re-created
  const isVisibleRef = useRef(isVisible);
  useEffect(() => { isVisibleRef.current = isVisible; }, [isVisible]);

  const terminalIdRef = useRef(terminalId);
  useEffect(() => { terminalIdRef.current = terminalId; }, [terminalId]);

  const fit = useCallback(() => {
    const el = containerRef.current;
    if (!fitAddonRef.current || !termRef.current || !el) return;
    // CRITICAL: never fit a hidden (display:none -> 0x0) container. The Terminal
    // surface stays mounted but hidden while the Agent surface is active; a
    // ResizeObserver fires fit() at 0x0, which reflows xterm to ~0 cols/rows and
    // DESTROYS the scrollback buffer (banner + prior output vanish on switch-back).
    if (el.clientWidth === 0 || el.clientHeight === 0 || el.offsetParent === null) return;
    try {
      fitAddonRef.current.fit();
    } catch {
      // container not measurable yet
    }
  }, [containerRef]);

  const sendResize = useCallback((ws: WebSocket) => {
    if (ws.readyState === WebSocket.OPEN && termRef.current) {
      ws.send(JSON.stringify({
        type: 'resize',
        cols: termRef.current.cols,
        rows: termRef.current.rows,
      }));
    }
  }, []);

  const handleOpen = useCallback((ws: WebSocket) => {
    attachedRef.current = false;
    const cols = termRef.current?.cols ?? 80;
    const rows = termRef.current?.rows ?? 24;
    ws.send(JSON.stringify({ type: 'attach', sessionId: terminalIdRef.current, cols, rows }));
  }, []);

  const handleMessage = useCallback((msg: Record<string, unknown>) => {
    if (!termRef.current) return;

    if (msg.type === 'connected') {
      attachedRef.current = true;
      if (!hasEverConnectedRef.current) {
        hasEverConnectedRef.current = true;
        setHasEverConnected(true);
      }
      // If this is a fresh session (not restored), clear stale terminal content
      if (!msg.restored) {
        termRef.current.clear();
      } else {
        const bytes = typeof msg.scrollbackBytes === 'number' ? msg.scrollbackBytes : 0;
        if (bytes > 0) setResumedInfo({ bytes });
      }
      return;
    }

    if (msg.type === 'error' && msg.code === 'terminal_stopped') {
      // The surface swaps in the stopped tile once the live list says so;
      // until then this screen must not pass for a working shell.
      termRef.current.write('\r\n[This terminal is stopped. Start it again from its tile.]\r\n');
      return;
    }

    if (msg.type === 'scrollback' && typeof msg.data === 'string') {
      // Clear terminal before replaying scrollback to avoid duplicates on reconnect
      termRef.current.clear();
      termRef.current.write(msg.data);
      return;
    }

    if (msg.type === 'output' && typeof msg.data === 'string') {
      termRef.current.write(msg.data);
    } else if (msg.type === 'exit') {
      termRef.current.write(`\r\n[Shell exited with code ${msg.code}]\r\n`);
    } else if (msg.type === 'error') {
      termRef.current.write(`\r\n[Error: ${msg.error}]\r\n`);
    }
  }, []);

  const { isConnected, wsRef } = useWebSocketBase({
    path: '/ws/terminal',
    onMessage: handleMessage,
    onOpen: handleOpen,
    label: 'Terminal',
    enabled: wsEnabled,
  });

  const clearResumedInfo = useCallback(() => setResumedInfo(null), []);

  // Clear the visible scrollback (leaves the PTY untouched).
  const clear = useCallback(() => { termRef.current?.clear(); }, []);

  // Send raw bytes over the same WS channel xterm's onData uses. Mirrors
  // the {type:'input', data} contract the server's terminal route expects.
  const sendInput = useCallback((data: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data }));
    }
  }, [wsRef]);

  // Initialize terminal once on first visibility, clean up only on unmount.
  useEffect(() => {
    if (initializedRef.current || !isVisible || !containerRef.current) return;

    initializedRef.current = true;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: fontSize ?? DEFAULT_FONT_SIZE,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Consolas', monospace",
      fontWeightBold: '700',
      lineHeight: 1.2,
      scrollback: 5000,
      // Nudge low-contrast ANSI colors toward legibility without flattening the theme.
      minimumContrastRatio: 1.1,
      theme: {
        background: '#0a0a0a',
        foreground: '#e4e4e4',
        cursor: '#22c55e',
        selectionBackground: 'rgba(34, 197, 94, 0.3)',
        black: '#1a1a1a',
        red: '#ef4444',
        green: '#22c55e',
        yellow: '#eab308',
        blue: '#3b82f6',
        magenta: '#a855f7',
        cyan: '#06b6d4',
        white: '#e4e4e4',
        brightBlack: '#525252',
        brightRed: '#f87171',
        brightGreen: '#4ade80',
        brightYellow: '#facc15',
        brightBlue: '#60a5fa',
        brightMagenta: '#c084fc',
        brightCyan: '#22d3ee',
        brightWhite: '#ffffff',
      },
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    // Correct cell width for emoji/CJK/powerline glyphs so prompts stay aligned.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    // OSC 52: let shell apps copy to the system clipboard.
    term.loadAddon(new ClipboardAddon());
    term.open(containerRef.current);

    // GPU renderer for crisp, fast text. WebGL can lose its context (mobile
    // backgrounding, driver resets); on loss we dispose it and xterm falls back
    // to its built-in DOM renderer. If WebGL2 is unsupported the catch leaves
    // the DOM renderer in place -- still functional, just less crisp.
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => { try { webgl.dispose(); } catch { /* already disposed */ } });
      term.loadAddon(webgl);
    } catch { /* no WebGL2 -> DOM renderer */ }

    // Re-fit once the bundled font has loaded so cell metrics are measured
    // against the real glyph box, not the system-monospace fallback.
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => { try { fitAddon.fit(); } catch { /* not visible yet */ } });
    }

    // Let the browser handle Ctrl+V (paste) and Ctrl+C (copy when selection exists).
    // Returning false tells xterm to skip its key handler so the native event fires.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      if (event.ctrlKey && event.key === 'v') return false;
      if (event.ctrlKey && event.key === 'c' && term.hasSelection()) return false;
      return true;
    });

    termRef.current = term;
    fitAddonRef.current = fitAddon;

    term.onData((data) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data }));
      }
    });

    // Mobile single-finger vertical drag handling. xterm's only scrollable node
    // (.xterm-viewport) is a *sibling* of the painted .xterm-screen, never an
    // ancestor, so iOS touch-scroll can't reach it from a touch on the content
    // and chains to the document instead (the page moves, not the terminal).
    // We therefore drive scrolling ourselves and preventDefault to stop chaining:
    //   - alternate buffer (vim/less/top/htop/tmux/fzf/man): translate swipes into
    //     CSI arrow sequences so these apps can be navigated without a keyboard.
    //   - normal buffer: scroll xterm's own scrollback ~1:1 with the finger.
    const SWIPE_STEP_PX = 25;
    const mountEl = containerRef.current;
    let touchStartY: number | null = null;
    let emittedAccumY = 0;
    // Captured per gesture so normal-buffer scrolling tracks the finger 1:1.
    let pxPerLine = SWIPE_STEP_PX;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) { touchStartY = null; return; }
      touchStartY = e.touches[0].clientY;
      emittedAccumY = 0;
      pxPerLine = mountEl.clientHeight / Math.max(term.rows, 1) || SWIPE_STEP_PX;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (touchStartY === null || e.touches.length !== 1) return;
      const isAlt = term.buffer.active.type === 'alternate';
      // Coarse line-stepped swipes for arrow nav; ~1:1 with the finger for scrollback.
      const step = isAlt ? SWIPE_STEP_PX : pxPerLine;
      const dy = e.touches[0].clientY - touchStartY;
      const net = dy - emittedAccumY;
      if (Math.abs(net) < step) return;
      const steps = Math.trunc(net / step);
      if (isAlt) {
        const seq = steps < 0 ? '\x1b[B' : '\x1b[A';
        const n = Math.abs(steps);
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          for (let i = 0; i < n; i++) {
            wsRef.current.send(JSON.stringify({ type: 'input', data: seq }));
          }
        }
      } else {
        // Finger down (steps > 0) reveals older lines -> scroll up; matches the
        // arrow-key sign convention above.
        term.scrollLines(-steps);
      }
      emittedAccumY += steps * step;
      e.preventDefault();
    };
    const onTouchEnd = () => { touchStartY = null; emittedAccumY = 0; };

    mountEl.addEventListener('touchstart', onTouchStart, { passive: true });
    mountEl.addEventListener('touchmove', onTouchMove, { passive: false });
    mountEl.addEventListener('touchend', onTouchEnd, { passive: true });
    mountEl.addEventListener('touchcancel', onTouchEnd, { passive: true });
    touchHandlersRef.current = { el: mountEl, start: onTouchStart, move: onTouchMove, end: onTouchEnd };

    const observer = new ResizeObserver(() => {
      fit();
      if (wsRef.current) sendResize(wsRef.current);
    });
    observer.observe(containerRef.current);
    resizeObserverRef.current = observer;

    requestAnimationFrame(() => {
      fit();
      setWsEnabled(true);
    });
    // `fontSize` is read once for the initial terminal; live changes are applied
    // by the dedicated font-size effect below (adding it here would re-init).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, containerRef, fit, sendResize, wsRef]);

  // Unmount-only cleanup (WebSocket cleanup handled by useWebSocketBase)
  useEffect(() => {
    return () => {
      resizeObserverRef.current?.disconnect();
      const h = touchHandlersRef.current;
      if (h) {
        h.el.removeEventListener('touchstart', h.start);
        h.el.removeEventListener('touchmove', h.move);
        h.el.removeEventListener('touchend', h.end);
        h.el.removeEventListener('touchcancel', h.end);
        touchHandlersRef.current = null;
      }
      if (termRef.current) {
        termRef.current.dispose();
        termRef.current = null;
      }
      fitAddonRef.current = null;
      initializedRef.current = false;
    };
  }, []);

  // Re-fit AND repaint when the tab becomes visible again. The terminal stays
  // mounted (display:none) while another surface is active; a hidden container
  // can drop the WebGL backing store, so the prior scrollback is left unpainted
  // on re-show even though xterm's buffer is intact. A full refresh forces the
  // active renderer (WebGL or the DOM fallback) to repaint the visible rows.
  useEffect(() => {
    if (isVisible && initializedRef.current) {
      requestAnimationFrame(() => {
        fit();
        if (wsRef.current) sendResize(wsRef.current);
        const term = termRef.current;
        if (term) {
          try { term.refresh(0, Math.max(0, term.rows - 1)); } catch { /* not ready */ }
        }
      });
    }
  }, [isVisible, fit, sendResize, wsRef]);

  // Apply a live font-size change (zoom) and re-fit so the PTY gets the new dims.
  useEffect(() => {
    if (!initializedRef.current || !termRef.current || fontSize == null) return;
    termRef.current.options.fontSize = fontSize;
    requestAnimationFrame(() => {
      fit();
      if (wsRef.current) sendResize(wsRef.current);
    });
  }, [fontSize, fit, sendResize, wsRef]);

  let connectionState: TerminalConnectionState;
  if (isConnected && hasEverConnected) {
    connectionState = 'connected';
  } else if (!isConnected && hasEverConnected) {
    connectionState = 'reconnecting';
  } else {
    connectionState = 'connecting';
  }

  return {
    isConnected,
    connectionState,
    resumedInfo,
    clearResumedInfo,
    sendInput,
    clear,
  };
}
