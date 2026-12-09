// @vitest-environment jsdom
/**
 * The shell's small hooks: the page title (header + document.title), Ctrl+J for
 * the chat panel, and giving focus back to whatever opened an overlay.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, renderHook, fireEvent, cleanup, act } from '@testing-library/react';
import { useState } from 'react';
import { usePageTitle } from '../../hooks/usePageTitle';
import { TOGGLE_CHAT_PANEL_EVENT } from '../../lib/chat-open';
import { useShellTitle, useChatPanelHotkey, useReturnFocus } from './shell-hooks';

afterEach(() => { cleanup(); document.title = ''; });

describe('useShellTitle (SHELL-08, CROSS-11)', () => {
  it('names the route from the nav and sets the document title', () => {
    const { result } = renderHook(() => useShellTitle('/councils'));
    expect(result.current).toBe('Councils');
    expect(document.title).toBe('Councils - ExSecAI');
  });

  it('a nested route takes its section title', () => {
    const { result } = renderHook(() => useShellTitle('/tasks/abc'));
    expect(result.current).toBe('Tasks');
  });

  it('a page that knows its own title wins over the route', () => {
    function Page() { usePageTitle('Quarterly report'); return null; }
    const seen: string[] = [];
    function Shell() { seen.push(useShellTitle('/tasks/abc')); return <Page />; }
    render(<Shell />);
    expect(seen[seen.length - 1]).toBe('Quarterly report');
    expect(document.title).toBe('Quarterly report - ExSecAI');
  });

  it('a route with no title still gets the app name', () => {
    renderHook(() => useShellTitle('/no-such-page'));
    expect(document.title).toBe('ExSecAI');
  });

  it('/more is titled More', () => {
    const { result } = renderHook(() => useShellTitle('/more'));
    expect(result.current).toBe('More');
  });
});

describe('useChatPanelHotkey (CHAT-09, decision D3)', () => {
  function pressCtrlJ(target: EventTarget = window) {
    const e = new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  }

  it('Ctrl+J toggles the chat panel', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    renderHook(() => useChatPanelHotkey('/tasks'));
    const e = pressCtrlJ();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
  });

  it('leaves Ctrl+J to the IDE on /ide', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    renderHook(() => useChatPanelHotkey('/ide/abc'));
    const e = pressCtrlJ();
    expect(seen).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
  });

  it('leaves Ctrl+J to a terminal or code editor that has focus', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    renderHook(() => useChatPanelHotkey('/tasks'));
    const term = document.createElement('div');
    term.className = 'xterm';
    const area = document.createElement('textarea');
    term.appendChild(area);
    document.body.appendChild(term);
    area.focus();
    pressCtrlJ(area);
    expect(seen).not.toHaveBeenCalled();
    term.remove();
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
  });
});

describe('useReturnFocus (SHELL-05)', () => {
  it('gives focus back to the opener when an overlay closes and focus fell to the body', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      useReturnFocus(open);
      return (
        <>
          <button onClick={() => setOpen(true)}>opener</button>
          {open && <div role="dialog"><button onClick={() => setOpen(false)}>inside</button></div>}
        </>
      );
    }
    const { getByText } = render(<Harness />);
    const opener = getByText('opener');
    opener.focus();
    fireEvent.click(opener);
    act(() => { getByText('inside').focus(); });
    fireEvent.click(getByText('inside'));
    expect(document.activeElement).toBe(opener);
  });

  it('leaves focus alone when the user already moved it somewhere real', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      useReturnFocus(open);
      return (
        <>
          <button onClick={() => setOpen(true)}>opener</button>
          <input aria-label="elsewhere" />
          {open && <button onClick={() => setOpen(false)}>inside</button>}
        </>
      );
    }
    const { getByText, getByLabelText } = render(<Harness />);
    getByText('opener').focus();
    fireEvent.click(getByText('opener'));
    const elsewhere = getByLabelText('elsewhere');
    elsewhere.focus();
    fireEvent.click(getByText('inside'));
    expect(document.activeElement).toBe(elsewhere);
  });
});
