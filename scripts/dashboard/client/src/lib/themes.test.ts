import { describe, it, expect } from 'vitest';
import { THEMES, getTheme, isDarkTheme, migrateThemeId, applyThemeToRoot, type ThemeId } from './themes';

// Minimal stand-in for documentElement so we can test DOM effects without jsdom.
function makeFakeRoot() {
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  return {
    classList: {
      add: (c: string) => { classes.add(c); },
      remove: (c: string) => { classes.delete(c); },
      contains: (c: string) => classes.has(c),
    },
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
    getAttribute: (k: string) => attrs[k] ?? null,
  };
}

describe('THEMES registry', () => {
  it('contains the shipping themes', () => {
    const ids = THEMES.map(t => t.id).sort();
    expect(ids).toEqual([
      'midnight', 'ocean', 'ember', 'royal',
      'mocha', 'tokyo-night', 'rose-pine', 'kanagawa', 'everforest', 'gruvbox', 'dracula', 'nord',
      'github-dimmed', 'poimandres', 'vesper', 'oxocarbon', 'ayu-mirage', 'night-owl', 'solarized',
      'orca', 'carbon', 'zinc', 'slate', 'stone', 'gunmetal',
      'oled', 'graphite', 'synthwave',
      'paper', 'frost', 'dawn', 'sky',
    ].sort());
  });

  it('every theme id is unique', () => {
    expect(new Set(THEMES.map(t => t.id)).size).toBe(THEMES.length);
  });
  it('every theme has a name, mode and family', () => {
    for (const t of THEMES) {
      expect(t.name).toBeTruthy();
      expect(['dark', 'light']).toContain(t.mode);
      expect(['core', 'gray', 'classic', 'modern']).toContain(t.family);
    }
  });

  it('has a balanced split of dark and light themes', () => {
    const dark = THEMES.filter(t => t.mode === 'dark').length;
    const light = THEMES.filter(t => t.mode === 'light').length;
    expect(dark).toBeGreaterThanOrEqual(3);
    expect(light).toBeGreaterThanOrEqual(3);
  });
});

describe('getTheme', () => {
  it('returns the matching theme', () => {
    expect(getTheme('ocean').name).toBe('Ocean');
  });
  it('falls back to midnight for an unknown id', () => {
    expect(getTheme('nope' as ThemeId).id).toBe('midnight');
  });
});

describe('isDarkTheme', () => {
  it('is true for dark themes', () => {
    expect(isDarkTheme('royal')).toBe(true);
  });
  it('is false for light themes', () => {
    expect(isDarkTheme('dawn')).toBe(false);
  });
});

describe('migrateThemeId', () => {
  it('maps the legacy "dark" value to midnight', () => {
    expect(migrateThemeId('dark')).toBe('midnight');
  });
  it('maps the legacy "light" value to paper', () => {
    expect(migrateThemeId('light')).toBe('paper');
  });
  it('passes through a valid theme id', () => {
    expect(migrateThemeId('ember')).toBe('ember');
  });
  it('falls back to midnight for null or junk', () => {
    expect(migrateThemeId(null)).toBe('midnight');
    expect(migrateThemeId('purple-haze')).toBe('midnight');
  });
});

describe('applyThemeToRoot', () => {
  it('sets the data-theme attribute to the theme id', () => {
    const root = makeFakeRoot();
    applyThemeToRoot('ocean', root);
    expect(root.getAttribute('data-theme')).toBe('ocean');
  });

  it('adds the "light" class for light themes', () => {
    const root = makeFakeRoot();
    applyThemeToRoot('paper', root);
    expect(root.classList.contains('light')).toBe(true);
  });

  it('removes the "light" class for dark themes', () => {
    const root = makeFakeRoot();
    root.classList.add('light'); // simulate previously-light state
    applyThemeToRoot('midnight', root);
    expect(root.classList.contains('light')).toBe(false);
  });
});
