import { describe, it, expect } from 'vitest';
import HTML from '../../index.html?raw';
import { THEMES, migrateThemeId } from './themes';

/*
 * THE FIRST-PAINT THEME SCRIPT KNOWS EVERY THEME (DESIGN-SYSTEM section 12,
 * 2026-10-27).
 *
 * index.html applies the saved theme synchronously before the bundle loads, so
 * a light-theme user does not see the dark default flash. Its own id list held
 * only the original 8 of the 32 themes, so the other 24 painted Midnight (or
 * Paper) first and then jumped when React mounted. index.html cannot import
 * lib/themes.ts, so this test is the drift check that makes the two lists one:
 * it RUNS the inline script for every stored value and compares the result with
 * what migrateThemeId + applyThemeToRoot produce.
 */
function firstPaintScript(): string {
  const scripts = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const theme = scripts.filter((s) => s.includes('data-theme'));
  if (theme.length !== 1) throw new Error(`expected one inline theme script in index.html, found ${theme.length}`);
  return theme[0];
}

function runFirstPaint(stored: string | null, prefersDark = true) {
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  const documentStub = {
    documentElement: {
      setAttribute: (k: string, v: string) => { attrs[k] = v; },
      classList: { add: (c: string) => { classes.add(c); } },
    },
  };
  const windowStub = { matchMedia: () => ({ matches: prefersDark }) };
  const localStorageStub = { getItem: () => stored };
  new Function('window', 'document', 'localStorage', firstPaintScript())(windowStub, documentStub, localStorageStub);
  return { theme: attrs['data-theme'], light: classes.has('light') };
}

describe('index.html first-paint theme script', () => {
  for (const t of THEMES) {
    it(`applies ${t.id} (${t.mode}) exactly as the app will`, () => {
      expect(runFirstPaint(t.id)).toEqual({ theme: t.id, light: t.mode === 'light' });
    });
  }

  it('maps the legacy boolean values as migrateThemeId does', () => {
    expect(runFirstPaint('dark').theme).toBe(migrateThemeId('dark'));
    expect(runFirstPaint('light')).toEqual({ theme: migrateThemeId('light'), light: true });
  });

  // The other direction: an id still listed in index.html after it left
  // THEMES would be applied there and replaced by the default once React ran.
  it('applies no id that THEMES does not know', () => {
    const quoted = [...firstPaintScript().matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
    expect(quoted.length).toBeGreaterThanOrEqual(THEMES.length);
    for (const token of quoted) expect(runFirstPaint(token, true).theme, token).toBe(migrateThemeId(token));
  });

  it('falls back to the system preference for an unknown or missing value', () => {
    expect(runFirstPaint('nope', true)).toEqual({ theme: 'midnight', light: false });
    expect(runFirstPaint(null, false)).toEqual({ theme: 'paper', light: true });
  });
});
