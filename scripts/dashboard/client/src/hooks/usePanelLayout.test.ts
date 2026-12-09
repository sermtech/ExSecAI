// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { usePanelLayout } from './usePanelLayout';

const dockedWidth = () => document.documentElement.style.getPropertyValue('--panel-docked-width');

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('usePanelLayout: the page margin the panel reserves (--panel-docked-width)', () => {
  it('docked reserves the panel width, so the page shows beside it', () => {
    localStorage.setItem('secretary-panel-mode', 'docked');
    localStorage.setItem('secretary-panel-width', '500');
    renderHook(() => usePanelLayout({ isOpen: true, isMobile: false }));
    expect(dockedWidth()).toBe('500px');
  });

  it('fullscreen reserves NOTHING: the panel covers the page below the top bar, and a 100vw margin squeezed that bar to 0px so its controls drew over each other', () => {
    localStorage.setItem('secretary-panel-mode', 'fullscreen');
    renderHook(() => usePanelLayout({ isOpen: true, isMobile: false }));
    expect(dockedWidth()).toBe('0px');
  });
});

describe('usePanelLayout: the panel surface is solid in every mode', () => {
  for (const mode of ['docked', 'floating', 'fullscreen'] as const) {
    for (const isMobile of [false, true]) {
      it(`${mode}, ${isMobile ? 'compact' : 'desktop'}: opaque --bg-primary and no blur, so the page never shows through the chat`, () => {
        localStorage.setItem('secretary-panel-mode', mode);
        const { result } = renderHook(() => usePanelLayout({ isOpen: true, isMobile }));
        expect(result.current.panelStyle.background).toBe('var(--bg-primary)');
        expect(result.current.panelStyle.backdropFilter).toBeUndefined();
      });
    }
  }

  it('closed: sets no background, as before', () => {
    const { result } = renderHook(() => usePanelLayout({ isOpen: false, isMobile: false }));
    expect(result.current.panelStyle.background).toBeUndefined();
  });
});

describe('calm shell placement (2026-10-27)', () => {
  it('compact, keyboard down: the sheet stops ABOVE the tab bar, so Chat and the other tabs stay reachable', () => {
    const { result } = renderHook(() => usePanelLayout({ isOpen: true, isMobile: true, keyboardHeight: 0 }));
    expect(result.current.panelStyle.bottom).toBe('calc(var(--tabbar-height) + env(safe-area-inset-bottom))');
  });

  it('compact, keyboard up: the sheet sits on the keyboard (the tab bar is behind it anyway)', () => {
    const { result } = renderHook(() => usePanelLayout({ isOpen: true, isMobile: true, keyboardHeight: 300 }));
    expect(result.current.panelStyle.bottom).toBe(300);
  });

  it('starts below the header in every mode, using the header height token', () => {
    for (const isMobile of [true, false]) {
      const { result } = renderHook(() => usePanelLayout({ isOpen: true, isMobile }));
      expect(result.current.panelStyle.top).toBe('var(--header-height)');
    }
  });
});
