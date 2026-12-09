// Theme registry + pure helpers for the dashboard's color schemes.
//
// Each theme maps 1:1 to a CSS block in index.css:
//   - palette  -> :root[data-theme="<id>"] { ...CSS variables... }
//   - mode     -> the "light" class on <html> drives the shared light-mode
//                 structural overrides (scrollbar, glass-sidebar, dot-grid, ...)
// applyThemeToRoot() sets both. Keeping this logic pure makes it unit-testable
// without a DOM and keeps useTheme.ts a thin React wrapper.

export type ThemeMode = 'dark' | 'light';

/** Picker section. 'core' = the original eight; the rest group the 2026-10 additions. */
export type ThemeFamily = 'core' | 'gray' | 'classic' | 'modern';

export interface Theme {
  id: string;
  name: string;
  mode: ThemeMode;
  family: ThemeFamily;
  blurb: string;
}

// Colors live only in index.css; the picker swatch reads them through
// [data-theme-preview="<id>"], so this registry carries no hex values.
export const THEMES = [
  { id: 'midnight', name: 'Midnight', mode: 'dark', family: 'core', blurb: 'Classic dark, green accent' },
  { id: 'ocean', name: 'Ocean', mode: 'dark', family: 'core', blurb: 'Slate-blue, cyan accent' },
  { id: 'ember', name: 'Ember', mode: 'dark', family: 'core', blurb: 'Warm charcoal, amber accent' },
  { id: 'royal', name: 'Royal', mode: 'dark', family: 'core', blurb: 'Deep indigo, violet accent' },
  { id: 'orca', name: 'Orca', mode: 'dark', family: 'gray', blurb: 'Neutral charcoal, monochrome' },
  { id: 'carbon', name: 'Carbon', mode: 'dark', family: 'gray', blurb: 'Deepest neutral grey, teal accent' },
  { id: 'zinc', name: 'Zinc', mode: 'dark', family: 'gray', blurb: 'Cool neutral grey, sky-blue accent' },
  { id: 'slate', name: 'Slate', mode: 'dark', family: 'gray', blurb: 'Blue-grey steel, steel-blue accent' },
  { id: 'stone', name: 'Stone', mode: 'dark', family: 'gray', blurb: 'Warm grey, sand accent' },
  { id: 'gunmetal', name: 'Gunmetal', mode: 'dark', family: 'gray', blurb: 'Lighter mid-grey, azure accent' },
  { id: 'mocha', name: 'Catppuccin Mocha', mode: 'dark', family: 'classic', blurb: 'Soft pastel on blue-grey, mauve accent' },
  { id: 'tokyo-night', name: 'Tokyo Night', mode: 'dark', family: 'classic', blurb: 'Neon city blue on ink, periwinkle accent' },
  { id: 'rose-pine', name: 'Rose Pine', mode: 'dark', family: 'classic', blurb: 'Muted aubergine, dusty rose accent' },
  { id: 'kanagawa', name: 'Kanagawa Wave', mode: 'dark', family: 'classic', blurb: 'Hokusai ink and parchment, indigo accent' },
  { id: 'everforest', name: 'Everforest', mode: 'dark', family: 'classic', blurb: 'Low-glare forest green-grey, sage accent' },
  { id: 'gruvbox', name: 'Gruvbox Dark', mode: 'dark', family: 'classic', blurb: 'Retro warm brown, orange accent' },
  { id: 'dracula', name: 'Dracula', mode: 'dark', family: 'classic', blurb: 'High-saturation purple night' },
  { id: 'nord', name: 'Nord Night', mode: 'dark', family: 'classic', blurb: 'Arctic slate, frost cyan accent' },
  { id: 'github-dimmed', name: 'GitHub Dimmed', mode: 'dark', family: 'classic', blurb: 'GitHub soft-dark slate, blue accent' },
  { id: 'poimandres', name: 'Poimandres', mode: 'dark', family: 'classic', blurb: 'Cool storm blue, bright mint accent' },
  { id: 'vesper', name: 'Vesper', mode: 'dark', family: 'classic', blurb: 'Near-black minimal, warm peach accent' },
  { id: 'oxocarbon', name: 'Oxocarbon', mode: 'dark', family: 'classic', blurb: 'IBM Carbon neutral grey, blue accent' },
  { id: 'ayu-mirage', name: 'Ayu Mirage', mode: 'dark', family: 'classic', blurb: 'Dusky blue-grey, marigold accent' },
  { id: 'night-owl', name: 'Night Owl', mode: 'dark', family: 'classic', blurb: 'Deep ocean navy, soft blue accent' },
  { id: 'solarized', name: 'Solarized Dark', mode: 'dark', family: 'classic', blurb: 'The original low-contrast teal' },
  { id: 'oled', name: 'OLED Mono', mode: 'dark', family: 'modern', blurb: 'Pure black, white-on-black, no hue' },
  { id: 'graphite', name: 'Graphite', mode: 'dark', family: 'modern', blurb: 'Cool near-black, soft indigo accent' },
  { id: 'synthwave', name: 'Synthwave', mode: 'dark', family: 'modern', blurb: 'Neon magenta on midnight purple' },
  { id: 'paper', name: 'Paper', mode: 'light', family: 'core', blurb: 'Classic light, green accent' },
  { id: 'frost', name: 'Nord Frost', mode: 'light', family: 'core', blurb: 'Muted Nordic blue' },
  { id: 'dawn', name: 'Dawn', mode: 'light', family: 'core', blurb: 'Warm cream, coral accent' },
  { id: 'sky', name: 'Sky', mode: 'light', family: 'core', blurb: 'Crisp white, azure accent' },
] as const satisfies readonly Theme[];

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'midnight';
const VALID_IDS = new Set<string>(THEMES.map(t => t.id));

// Legacy localStorage values from the old boolean dark/light toggle.
const LEGACY: Record<string, ThemeId> = { dark: 'midnight', light: 'paper' };

export function getTheme(id: string): Theme {
  return THEMES.find(t => t.id === id) ?? THEMES.find(t => t.id === DEFAULT_THEME)!;
}

export function isDarkTheme(id: string): boolean {
  return getTheme(id).mode === 'dark';
}

/** Resolve a stored value (legacy boolean-era string or a theme id) to a valid ThemeId. */
export function migrateThemeId(stored: string | null | undefined): ThemeId {
  if (!stored) return DEFAULT_THEME;
  if (VALID_IDS.has(stored)) return stored as ThemeId;
  if (stored in LEGACY) return LEGACY[stored];
  return DEFAULT_THEME;
}

/** Apply a theme to a documentElement-like root: set the palette attribute and the light/dark mode class. */
// Structural, not HTMLElement: this module is also type-checked under the node
// tsconfig (themes.css.test.ts imports it), which has no DOM lib.
export interface ThemeRoot {
  setAttribute(name: string, value: string): void;
  classList: { add(token: string): void; remove(token: string): void };
}

export function applyThemeToRoot(id: string, root: ThemeRoot): void {
  const theme = getTheme(id);
  root.setAttribute('data-theme', theme.id);
  if (theme.mode === 'light') {
    root.classList.add('light');
  } else {
    root.classList.remove('light');
  }
}
