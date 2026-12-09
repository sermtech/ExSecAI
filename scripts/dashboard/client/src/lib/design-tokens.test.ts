/**
 * The design-system foundation (docs/design/DESIGN-SYSTEM.md, phase P1) exists
 * and points only at real tokens.
 *
 * P1 adds vocabulary and changes no pixel: semantic colour utilities over the
 * existing theme variables, pointer variants, the three new type steps and the
 * named layers. What can go wrong is an alias that points at a variable no theme
 * declares -- Tailwind would emit the utility and it would render transparent --
 * so that is the main thing checked here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');

/** The body of the first block that starts with `head` (brace-matched). */
function block(head: string): string {
  const at = CSS.indexOf(head);
  if (at < 0) throw new Error(`index.css has no "${head}" block`);
  const open = CSS.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    if (CSS[i] === '}' && --depth === 0) return CSS.slice(open + 1, i);
  }
  throw new Error(`unclosed "${head}" block`);
}

function decls(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}

/** Variables the DEFAULT theme declares -- the floor every alias must reach. */
const ROOT = decls(block('[data-theme-preview="midnight"],'));

describe('design-system foundation (P1)', () => {
  it('defines pointer variants keyed to the input, not the width', () => {
    expect(CSS).toMatch(/@custom-variant\s+coarse\s*\(\s*@media\s*\(\s*pointer:\s*coarse\s*\)\s*\)\s*;/);
    expect(CSS).toMatch(/@custom-variant\s+fine\s*\(\s*@media\s*\(\s*pointer:\s*fine\s*\)\s*\)\s*;/);
  });

  it('exposes the semantic colours as utilities, each aliasing a declared theme variable', () => {
    const inline = decls(block('@theme inline'));
    const expected = ['bg', 'surface', 'surface-2', 'fg', 'fg-2', 'fg-muted', 'line',
      'line-strong', 'accent', 'on-accent', 'ok', 'warn', 'err', 'on-err', 'info', 'scrim'];
    for (const name of expected) {
      const value = inline.get(`--color-${name}`);
      expect(value, `--color-${name}`).toBeDefined();
      const target = /^var\((--[a-z0-9-]+)\)$/.exec(value!)?.[1];
      expect(target, `--color-${name} must be a bare var() alias, got ${value}`).toBeDefined();
      expect(ROOT.has(target!), `--color-${name} -> ${target} is not declared in the default theme`).toBe(true);
    }
  });

  it('adds the three new type steps with their line heights, and leaves the six old ones untouched', () => {
    const theme = decls(block('@theme {'));
    expect(theme.get('--text-title')).toBe('18px');
    expect(theme.get('--text-title--line-height')).toBe('24px');
    expect(theme.get('--text-heading')).toBe('22px');
    expect(theme.get('--text-heading--line-height')).toBe('28px');
    expect(theme.get('--text-display')).toBe('28px');
    expect(theme.get('--text-display--line-height')).toBe('34px');
    // The old steps keep NO line height in P1: adding one would move every one
    // of their ~1,800 uses, which is P3's job, page by page, with screenshots.
    for (const old of ['micro', 'mini', 'cap', 'body', 'note', 'lead']) {
      expect(theme.has(`--text-${old}--line-height`), `--text-${old} gained a line height`).toBe(false);
    }
    expect(theme.get('--text-body')).toBe('13px');
  });

  it('names the layers, in order', () => {
    const layers = ['sticky', 'raised', 'popover', 'header', 'dropdown', 'overlay', 'modal', 'toast', 'max'];
    const values = layers.map((name) => {
      const m = new RegExp(`@utility\\s+z-${name}\\s*\\{\\s*z-index:\\s*(\\d+)\\s*;\\s*\\}`).exec(CSS);
      expect(m, `@utility z-${name}`).not.toBeNull();
      return Number(m![1]);
    });
    expect([...values].sort((a, b) => a - b)).toEqual(values);
  });

  it('declares a scrim for dark and light themes, darker on dark (Rule T4)', () => {
    // Every dark theme inherits the default block's value and every light theme
    // carries the `.light` class, so these two declarations cover all themes.
    const alpha = (v: string | undefined) => Number(/^rgba\(0,\s*0,\s*0,\s*([\d.]+)\)$/.exec(v ?? '')?.[1]);
    const dark = alpha(ROOT.get('--scrim'));
    const light = alpha(decls(block(':root.light {')).get('--scrim'));
    expect(dark, 'default theme --scrim must be rgba(0, 0, 0, a)').toBeGreaterThan(0);
    expect(light, ':root.light --scrim must be rgba(0, 0, 0, a)').toBeGreaterThan(0);
    expect(dark).toBeGreaterThan(light);
  });

  it('lifts the small text steps on a touch screen only (Rule Y1, P3)', () => {
    const coarse = decls(block('TOUCH TYPE STEPS'));
    expect(coarse.get('--text-micro')).toBe('11px');
    expect(coarse.get('--text-mini')).toBe('12px');
    expect(coarse.get('--text-body')).toBe('14px');
    // The mouse keeps desktop density: the @theme values are unchanged.
    const theme = decls(block('@theme {'));
    expect(theme.get('--text-micro')).toBe('10px');
    expect(theme.get('--text-mini')).toBe('11px');
  });
});

