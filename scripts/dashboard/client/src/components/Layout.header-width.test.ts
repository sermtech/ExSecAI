import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * THE APP HEADER SPANS THE WINDOW WHEN THE CHAT PANEL IS DOCKED (2026-10-29).
 *
 * `.main-content` reserves the docked panel's width as a right margin, and the
 * header lives inside it -- so the header used to end where the page ends: its
 * icons sat mid-screen and the 52px band above the panel (which starts at
 * --header-height in every mode) was empty. `.app-header` hands that margin
 * back, as full screen already does by reserving nothing. jsdom has no layout,
 * so this pins the two rules side by side; the browser measurement is recorded
 * in docs/decisions/2026-10.md.
 */
const CSS = readFileSync(join(__dirname, '..', 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const LAYOUT = readFileSync(join(__dirname, 'Layout.tsx'), 'utf8');

function desktopRule(selector: string): string {
  const media = CSS.match(/@media \(min-width: 1024px\) \{([\s\S]*?\n)\}/g) ?? [];
  for (const block of media) {
    const m = block.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`));
    if (m) return m[1];
  }
  return '';
}

describe('app header vs the docked chat panel', () => {
  it('the page column reserves the docked width and the header hands it back', () => {
    expect(desktopRule('.main-content')).toMatch(/margin-right:\s*var\(--panel-docked-width, 0px\)/);
    expect(desktopRule('.app-header')).toMatch(/margin-right:\s*calc\(var\(--panel-docked-width, 0px\) \* -1\)/);
  });

  it('the header carries the class', () => {
    expect(LAYOUT).toMatch(/<header[\s\S]{0,200}className=\{`[^`]*\bapp-header\b/);
  });
});
