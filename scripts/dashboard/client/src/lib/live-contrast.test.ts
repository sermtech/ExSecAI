import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEMES } from './themes';
import { PRESET_COLORS } from './workspace-colors';

/*
 * THE ACTIVE GROUP'S "LIVE" COLORS READ ON EVERY THEME (2026-10-18).
 *
 * The navigator's Active group has no card (calm D11) and no rail (removed
 * 2026-11-06), and a running agent's row in it is washed (--live-wash, --live-wash-strong when
 * it is also the chat on screen); its "running ..." line is --live-text, which
 * every list uses. All of it derives from the theme's own --status-info, and 32
 * themes each choose that blue: measured before this test, the running line was
 * already under 4.5:1 on Frost, Dawn and Sky, and a wash pushed Nord, GitHub
 * Dimmed and Solarized under too. A theme added tomorrow is held to the same bar
 * here rather than by someone remembering to look.
 *
 * Reads index.css from disk (same arrangement as themes.css.test.ts) and paints
 * the layers in the order the browser does: page, navigator pane, row.
 */
const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');

type Vars = Record<string, string>;
/** Every block whose selector list names the selector, merged in source order -- as the cascade does. */
function block(selectorTest: (sel: string) => boolean): Vars {
  const vars: Vars = {};
  for (const m of CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(',').map((s) => s.trim());
    if (!selectors.some(selectorTest)) continue;
    for (const d of m[2].matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) vars[d[1]] = d[2].trim();
  }
  return vars;
}
const ROOT = block((s) => s === ':root');
const LIGHT = block((s) => s === ':root.light');

type RGBA = [number, number, number, number];
function resolve(vars: Vars, value: string, depth = 0): RGBA {
  if (depth > 10) throw new Error(`token cycle at ${value}`);
  const v = value.trim();
  const ref = v.match(/^var\(--([\w-]+)\)$/);
  if (ref) {
    const next = vars[ref[1]];
    if (next === undefined) throw new Error(`--${ref[1]} is not declared`);
    return resolve(vars, next, depth + 1);
  }
  if (v === 'transparent') return [0, 0, 0, 0];
  if (v === 'white') return [255, 255, 255, 1];
  if (v === 'black') return [0, 0, 0, 1];
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const rgb = v.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const p = rgb[1].split(',').map((x) => Number(x.trim()));
    return [p[0], p[1], p[2], p[3] ?? 1];
  }
  // color-mix(in srgb, A P%, B) -- B gets the rest. Premultiplied, per spec.
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/);
  if (mix) {
    const p = Number(mix[2]) / 100;
    const a = resolve(vars, mix[1], depth + 1);
    const b = resolve(vars, mix[3], depth + 1);
    const alpha = a[3] * p + b[3] * (1 - p);
    if (alpha === 0) return [0, 0, 0, 0];
    const ch = (i: number) => (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / alpha;
    return [ch(0), ch(1), ch(2), alpha];
  }
  throw new Error(`unsupported color value: ${v}`);
}

/** Paint `top` over an opaque `under`. */
const over = (top: RGBA, under: RGBA): RGBA =>
  [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as RGBA;
const lum = (c: RGBA) => {
  const lin = (x: number) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
};
const contrast = (a: RGBA, b: RGBA) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

function themeVars(id: string, mode: 'dark' | 'light'): Vars {
  const own = id === 'midnight' ? {} : block((s: string) => s === `:root[data-theme="${id}"]`);
  return { ...ROOT, ...(mode === 'light' ? LIGHT : {}), ...own };
}

describe('the live (running agent) colors on every theme', () => {
  for (const t of THEMES) {
    it(`${t.id}: running text >= 4.5:1 on the pane and both washes; a lit row shows`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const pane = over(resolve(vars, 'var(--bg-secondary)'), page);
      const wash = over(resolve(vars, 'var(--live-wash)'), pane);
      const strong = over(resolve(vars, 'var(--live-wash-strong)'), pane);
      const text = over(resolve(vars, 'var(--live-text)'), wash);

      expect(contrast(text, pane), 'running line in a project group').toBeGreaterThanOrEqual(4.5);
      expect(contrast(text, wash), 'running line on a lit row').toBeGreaterThanOrEqual(4.5);
      expect(contrast(text, strong), 'running line on a lit, selected row').toBeGreaterThanOrEqual(4.5);
      // A lit row must show against the pane.
      expect(contrast(wash, pane), 'lit row against the pane').toBeGreaterThanOrEqual(1.04);
    });
  }
});

/*
 * THE NAVIGATOR'S PROJECT BANDS READ ON EVERY THEME (findability, 2026-11-06,
 * docs/plans/2026-11-06-chat-nav-findability.md AC2).
 *
 * Each project header is tinted with the workspace's own saved colour at
 * --nav-band-mix over the pane (index.css#nav-project-band); a project with no
 * colour gets --status-neutral. Only the project NAME sits on a band, in
 * --text-emphasis (--text-primary, except Solarized's brighter base2: its body text
 * has the least headroom of any theme and fell to 4.30:1 on a blue band), held to
 * 4.5:1 on a band of every
 * colour the create dialog offers, plus the two older colours still saved on the
 * live root (green and purple, from before the current palette). Muted text was
 * measured under 4.5:1 on a band in 20+ themes, so nothing muted is drawn on one:
 * the folder path sits below the band and an Active subheader uses a swatch.
 */
const BAND_COLORS = [...PRESET_COLORS, '#22c55e', '#a855f7'];
describe('the navigator project bands on every theme', () => {
  for (const t of THEMES) {
    it(`${t.id}: project names >= 4.5:1 on a band of every offered colour and the neutral band`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const pane = over(resolve(vars, 'var(--bg-secondary)'), page);
      const mix = vars['nav-band-mix'];
      expect(mix, '--nav-band-mix is declared').toMatch(/^\d+%$/);
      for (const color of [...BAND_COLORS, 'var(--status-neutral)']) {
        const band = over(resolve(vars, `color-mix(in srgb, ${color} ${mix}, transparent)`), pane);
        const ink = over(resolve(vars, 'var(--text-emphasis)'), band);
        expect(contrast(ink, band), `--text-emphasis on a ${color} band`).toBeGreaterThanOrEqual(4.5);
        // The band's arrow (--text-secondary) and "+" (--text-muted) are icons:
        // non-text contrast, 3:1 (WCAG 1.4.11).
        for (const icon of ['text-secondary', 'text-muted']) {
          const mark = over(resolve(vars, `var(--${icon})`), band);
          expect(contrast(mark, band), `--${icon} icon on a ${color} band`).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }
});

/*
 * THE TEXT RAMP READS ON EVERY THEME (design system Rule T3 / M1, 2026-10-19).
 *
 * Measured before this test: --text-muted, used ~790 times for hints and
 * timestamps, was under 4.5:1 on its own page in five themes (Sky 2.99, Dawn
 * 3.21, Paper 3.34, Frost 3.44, Ocean 4.47) and --text-tertiary in one (Dawn
 * 4.32). Checked on the page AND on the pane (cards and panels paint
 * --bg-secondary over the page), because a hint is read on both.
 */
describe('the text ramp on every theme', () => {
  for (const t of THEMES) {
    it(`${t.id}: primary, secondary, tertiary and muted text >= 4.5:1 on the page and the pane`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const pane = over(resolve(vars, 'var(--bg-secondary)'), page);
      for (const token of ['text-primary', 'text-secondary', 'text-tertiary', 'text-muted']) {
        const ink = over(resolve(vars, `var(--${token})`), page);
        expect(contrast(ink, page), `--${token} on the page`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(over(resolve(vars, `var(--${token})`), pane), pane), `--${token} on the pane`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

/*
 * TEXT ON THE ERROR FILL READS ON EVERY THEME (2026-10-20).
 *
 * A destructive button (`bg-err`) carries `text-on-err`. Measured before the
 * token: `text-white` on --status-error was under 4.5:1 in 27 of 32 themes
 * (2.3:1 on Mocha), and the near-black --on-accent ink failed on Paper, Sky,
 * Dawn and Solarized. Neither literal works everywhere, so the ink is a token
 * a theme overrides, and this holds every theme to the floor.
 */
describe('text on the error fill on every theme', () => {
  for (const t of THEMES) {
    it(`${t.id}: --on-err >= 4.5:1 on --status-error`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const fill = over(resolve(vars, 'var(--status-error)'), page);
      const ink = over(resolve(vars, 'var(--on-err)'), fill);
      expect(contrast(ink, fill), '--on-err on --status-error').toBeGreaterThanOrEqual(4.5);
    });
  }
});

/*
 * EVERY SURFACE TOKEN IS OPAQUE (calm redesign, 2026-10-27; CROSS-01).
 *
 * --bg-secondary was rgba(...,0.6) in 30 of 32 themes, designed for the old
 * blurred glass. The calm redesign removed the blur, so the header, the phone
 * tab bar and every sheet painted with `bg-surface` showed scrolled content
 * through them. Each translucent value was replaced by the colour it produced
 * over its theme's own --bg-primary, so the look on the page is unchanged.
 */
describe('surface tokens are opaque on every theme', () => {
  for (const t of THEMES) {
    it(`${t.id}: --bg-secondary and --bg-tertiary have no alpha`, () => {
      const vars = themeVars(t.id, t.mode);
      for (const token of ['bg-primary', 'bg-secondary', 'bg-tertiary']) {
        expect(resolve(vars, `var(--${token})`)[3], `--${token}`).toBe(1);
      }
    });
  }
});

/*
 * STATUS AND ACCENT INK READ ON THE SURFACES (design Rule M1; CROSS-06).
 *
 * The text ramp above was already held to 4.5:1, but the accent and the four
 * status colours are ALSO used as text (accent links and the editor's Save,
 * status words, error messages) and nothing held them. Measured 2026-10-27:
 * Sky accent 2.60, warning 2.99, success 3.53; Nord error 3.05, info 4.08 on
 * the pane. Checked on the page, the pane and --bg-tertiary (table bands,
 * pressed segments), plus the ink on the accent fill. Held on EVERY theme
 * since 2026-10-27 (Rule M1): the four reviewed themes first, then the rest --
 * Frost warning had measured 1.35:1, and Dawn, Solarized, GitHub Dimmed,
 * Everforest, Gruvbox, Dracula and Poimandres each had a status or accent ink
 * under 4.5:1 on one of the three surfaces.
 */
describe('status and accent ink on every theme', () => {
  for (const t of THEMES) {
    const id = t.id;
    it(`${id}: text ramp, accent and status >= 4.5:1 on page, pane and surface-2; ink on the accent fill`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const pane = over(resolve(vars, 'var(--bg-secondary)'), page);
      const raised = over(resolve(vars, 'var(--bg-tertiary)'), page);
      const inks = ['text-primary', 'text-secondary', 'text-tertiary', 'text-muted', 'accent-primary',
        'status-success', 'status-warning', 'status-error', 'status-info'];
      for (const token of inks) {
        for (const [name, bg] of [['page', page], ['pane', pane], ['surface-2', raised]] as const) {
          const ink = over(resolve(vars, `var(--${token})`), bg);
          expect(contrast(ink, bg), `--${token} on the ${name}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const fill = over(resolve(vars, 'var(--accent-primary)'), page);
      expect(contrast(over(resolve(vars, 'var(--on-accent)'), fill), fill), '--on-accent on the accent').toBeGreaterThanOrEqual(4.5);
    });
  }
});

/*
 * HIGHLIGHT AND CALLOUTS READ ON EVERY THEME (2026-10-28, prose editor toolbar).
 *
 * `==text==` paints --highlight-bg behind --text-emphasis text, and a GitHub alert paints
 * its type's --callout-* wash with a title in the type's color. Both sit on the
 * pane (editors and chat bubbles paint --bg-secondary). A theme's status color
 * is pitched for icons and fills, so the title is checked, not assumed.
 */
describe('highlight and callout colors on every theme', () => {
  const CALLOUTS = ['note', 'tip', 'important', 'warning', 'caution'];
  for (const t of THEMES) {
    it(`${t.id}: highlighted text, callout titles and callout text >= 4.5:1`, () => {
      const vars = themeVars(t.id, t.mode);
      const page = resolve(vars, 'var(--bg-primary)');
      const pane = over(resolve(vars, 'var(--bg-secondary)'), page);
      const mark = over(resolve(vars, 'var(--highlight-bg)'), pane);
      const text = over(resolve(vars, 'var(--text-emphasis)'), mark);
      expect(contrast(text, mark), 'text on a highlight').toBeGreaterThanOrEqual(4.5);
      expect(contrast(mark, pane), 'a highlight is visible').toBeGreaterThanOrEqual(1.15);
      for (const c of CALLOUTS) {
        const wash = over(resolve(vars, `var(--callout-${c}-bg)`), pane);
        const title = over(resolve(vars, `var(--callout-${c})`), wash);
        expect(contrast(title, wash), `${c} title`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(over(resolve(vars, 'var(--text-primary)'), wash), wash), `${c} body`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
