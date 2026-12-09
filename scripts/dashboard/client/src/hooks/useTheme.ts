import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { THEMES, getTheme, isDarkTheme, migrateThemeId, applyThemeToRoot, DEFAULT_THEME, type ThemeId } from '../lib/themes';

const STORAGE_KEY = 'theme';
const LAST_DARK_KEY = 'theme-last-dark';
const LAST_LIGHT_KEY = 'theme-last-light';

function initialThemeId(): ThemeId {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored) return migrateThemeId(stored);
  // First visit: honor the OS preference.
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  return prefersDark ? 'midnight' : 'paper';
}

/*
 * ONE theme state for the app (calm fixes, 2026-10-27, SHELL-12). Each
 * `useTheme()` call used to hold its own useState, so a switch made in the
 * status island left the command palette (and every Monaco editor) on the old
 * value until a reload. A module store read through useSyncExternalStore, the
 * same pattern as `lib/chat-open.ts` and `hooks/usePageTitle.ts`.
 */
let current: ThemeId | null = null;
const listeners = new Set<() => void>();

function read(): ThemeId {
  if (current === null) current = initialThemeId();
  return current;
}

function write(id: ThemeId): void {
  current = id;
  applyThemeToRoot(id, document.documentElement);
  localStorage.setItem(STORAGE_KEY, id);
  // Remember the last theme chosen in each mode so the light/dark toggle is reversible.
  localStorage.setItem(isDarkTheme(id) ? LAST_DARK_KEY : LAST_LIGHT_KEY, id);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Theme controller. Exposes the named-theme API (theme/setTheme/themes) plus the
 * legacy isDark/toggle pair that the Sun/Moon button and Monaco editors still use.
 * The first paint is applied by the inline script in index.html, which knows
 * only some of the theme ids; the effect below re-applies the stored theme on
 * mount (idempotent across callers) so any other id is corrected at once.
 */
export function useTheme() {
  const themeId = useSyncExternalStore(subscribe, read, read);
  useEffect(() => { applyThemeToRoot(themeId, document.documentElement); }, [themeId]);

  const setTheme = useCallback((id: ThemeId) => write(id), []);

  // Flip between the last-used dark and light themes (preserves the Sun/Moon button meaning).
  const toggle = useCallback(() => {
    const goingLight = isDarkTheme(read());
    const remembered = localStorage.getItem(goingLight ? LAST_LIGHT_KEY : LAST_DARK_KEY);
    write(remembered ? migrateThemeId(remembered) : (goingLight ? 'paper' : DEFAULT_THEME));
  }, []);

  return {
    theme: getTheme(themeId),
    themeId,
    setTheme,
    themes: THEMES,
    isDark: isDarkTheme(themeId),
    toggle,
  };
}
