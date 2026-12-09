// @vitest-environment jsdom
/**
 * ONE theme state for the whole app (SHELL-12). Each `useTheme()` call used to
 * keep its own copy, so switching to Light in the status island left the command
 * palette offering "Switch to Light Mode" and its first click did nothing.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// The store is module state: a fresh module per test starts from localStorage.
let useTheme: typeof import('./useTheme').useTheme;
beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('theme', 'midnight');
  vi.resetModules();
  ({ useTheme } = await import('./useTheme'));
});

describe('useTheme', () => {
  it('every caller sees a toggle made through any other caller', () => {
    const island = renderHook(() => useTheme());
    const palette = renderHook(() => useTheme());
    expect(island.result.current.isDark).toBe(true);
    expect(palette.result.current.isDark).toBe(true);

    act(() => island.result.current.toggle());

    expect(island.result.current.isDark).toBe(false);
    expect(palette.result.current.isDark).toBe(false);
  });

  it('setTheme applies the theme to the document and remembers it', () => {
    const a = renderHook(() => useTheme());
    const b = renderHook(() => useTheme());
    act(() => a.result.current.setTheme('paper'));
    expect(b.result.current.themeId).toBe('paper');
    expect(document.documentElement.getAttribute('data-theme')).toBe('paper');
    expect(localStorage.getItem('theme')).toBe('paper');
  });

  it('the light/dark toggle returns to the last dark theme chosen', () => {
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setTheme('paper'));
    act(() => result.current.toggle());
    expect(result.current.themeId).toBe('midnight');
  });
});

describe('useTheme first mount', () => {
  it('applies a stored theme the first-paint script does not know', async () => {
    localStorage.setItem('theme', 'paper');
    document.documentElement.setAttribute('data-theme', 'midnight');
    vi.resetModules();
    const fresh = (await import('./useTheme')).useTheme;
    renderHook(() => fresh());
    expect(document.documentElement.getAttribute('data-theme')).toBe('paper');
  });
});
