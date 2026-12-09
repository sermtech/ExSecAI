import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AMBIENT_ACCENT_DARK,
  AMBIENT_ACCENT_LIGHT,
  AMBIENT_DARK,
  AMBIENT_LIGHT,
  AMBIENT_STATES,
  isLightPalette,
} from './palette';

/**
 * A canvas cannot read a CSS custom property, so the ambient state accents are
 * ONE DECISION WRITTEN TWICE: the `--ambient-*` rows in `index.css` and the
 * tables in `palette.ts`. Two copies of a rule is how the two copies start
 * disagreeing, and the failure mode is quiet -- the page would tint itself one
 * colour while the field drew another, in one state, on one theme.
 *
 * Nothing in the type system can catch that, so it is caught here.
 */
const CSS = readFileSync(join(__dirname, '../../index.css'), 'utf8');

function declaredIn(block: string, name: string): string | null {
  const m = new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, 'm').exec(block);
  return m ? m[1].trim() : null;
}

/** `:root { ... }` -- the first top-level block, which is Midnight/dark. */
function rootBlock(): string {
  const start = CSS.indexOf(':root {');
  const end = CSS.indexOf('\n}', start);
  return CSS.slice(start, end);
}

/** `:root.light { ... }` -- shared by every light theme. */
function lightBlock(): string {
  const start = CSS.indexOf(':root.light {');
  const end = CSS.indexOf('\n}', start);
  return CSS.slice(start, end);
}

describe('ambient palette / CSS drift', () => {
  it('declares every state accent in :root, and they match the dark table', () => {
    const root = rootBlock();
    const mismatched: string[] = [];
    for (const state of AMBIENT_STATES) {
      const css = declaredIn(root, `--ambient-${state}`);
      const ts = AMBIENT_ACCENT_DARK[state];
      if (css !== ts) mismatched.push(`--ambient-${state}: css=${css} ts=${ts}`);
    }
    expect(mismatched).toEqual([]);
  });

  it('overrides exactly the warm/cool states on a pale ground, with matching values', () => {
    const light = lightBlock();
    const mismatched: string[] = [];
    for (const state of AMBIENT_STATES) {
      const css = declaredIn(light, `--ambient-${state}`);
      const ts = AMBIENT_ACCENT_LIGHT[state] ?? null;
      if (css !== ts) mismatched.push(`--ambient-${state}: css=${css} ts=${ts ?? '(none)'}`);
    }
    expect(mismatched).toEqual([]);
  });

  it('resolves --ambient-sa for every state', () => {
    const missing = AMBIENT_STATES.filter(
      (s) => !CSS.includes(`[data-ambient-state='${s}']`),
    );
    expect(missing).toEqual([]);
  });

  it('has a canvas palette for every state the stylesheet knows', () => {
    // butler shipped three canvas palettes against eight stylesheet rows, so
    // `error` drew a blue wave inside a red page and read as "waiting".
    for (const state of AMBIENT_STATES) {
      expect(AMBIENT_DARK[state].link).toHaveLength(3);
      expect(AMBIENT_LIGHT[state].link).toHaveLength(3);
      expect(AMBIENT_DARK[state].node).toMatch(/^rgba\(/);
      expect(AMBIENT_LIGHT[state].node).toMatch(/^rgba\(/);
    }
  });

  it('tells the two themes apart from the palette alone', () => {
    // The renderer never reads `data-theme`: it asks whether the node colour is
    // near-black, because brightness on a pale ground is ink density. If that
    // ever stopped being true the canvas would silently pick the wrong
    // blend mode on one theme.
    for (const state of AMBIENT_STATES) {
      expect(isLightPalette(AMBIENT_DARK[state].node)).toBe(false);
      expect(isLightPalette(AMBIENT_LIGHT[state].node)).toBe(true);
    }
  });
});
